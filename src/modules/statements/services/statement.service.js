const fs = require('fs/promises');
const crypto = require('crypto');
const { StatementImport } = require('../../../models/StatementImport');
const { StatementRow } = require('../../../models/StatementRow');
const ApiError = require('../../../utils/ApiError');
const logger = require('../../../config/logger');
const metrics = require('../../../config/metrics');
const { runWithTenant, LIVE } = require('../../../config/tenant');
const { validateUpload } = require('../validation/fileValidator');
const { parseFile } = require('../parsers');
const { extractTransactions } = require('../extraction/tableExtractor');
const { looksScanned, ocrAvailable, ocrPdf, notAvailable } = require('../ocr/ocr');
const { removeFile, displayName } = require('../upload/upload.middleware');
const { createSemaphore } = require('./semaphore');

// WORKFLOW (see docs/workflows.md): upload -> validate -> [background] extract
// -> intelligence steps -> review. This service only PREPARES data. It never
// writes to the real ledger; that is the import service's job, after the user confirms.

const runLimited = createSemaphore(Number(process.env.STATEMENT_CONCURRENCY) || 2);
const inflight = new Map(); // importId -> Promise (lets tests and shutdown wait for jobs)
const STAGING_DAYS = () => Number(process.env.STATEMENT_STAGING_DAYS) || 7;

const stageTracker = (importId) => {
    const open = new Map();
    return {
        async start(name) {
            open.set(name, Date.now());
            await StatementImport.updateOne({ _id: importId }, { $push: { stages: { name, status: 'running', startedAt: new Date() } } });
        },
        async finish(name, status = 'done', note) {
            await StatementImport.updateOne(
                { _id: importId, 'stages.name': name },
                { $set: { 'stages.$.status': status, 'stages.$.finishedAt': new Date(), ...(note ? { 'stages.$.note': note } : {}) } }
            );
        },
    };
};

// The processing steps after raw extraction. Each takes and returns the context,
// so new steps (categorise, duplicates, reconcile…) slot in without touching the rest.
const intelligenceSteps = () => require('./intelligence.service').steps;

const setStatus = (importId, processingStatus, extra = {}) =>
    StatementImport.updateOne({ _id: importId }, { $set: { processingStatus, ...extra } });

// Runs the intelligence steps in order. A failure in one step must NOT lose the
// extracted rows: it is recorded, and the user can still review by hand.
const runIntelligence = async ({ importId, userId }) => {
    const stages = stageTracker(importId);
    for (const step of intelligenceSteps()) {
        await setStatus(importId, step.status);
        await stages.start(step.name);
        try {
            const note = await step.run({ importId, userId });
            await stages.finish(step.name, 'done', note);
        } catch (err) {
            logger.warn({ step: step.name, code: err.code, message: err.message }, 'statement step failed; continuing with manual review');
            await stages.finish(step.name, 'failed', `This step could not run (${err.code || 'error'}); please review manually.`);
        }
    }
    await setStatus(importId, 'awaiting_confirmation');
};

const processStatement = async ({ importId, userId, filePath, fileType }) => {
    const started = Date.now();
    const stages = stageTracker(importId);
    try {
        await setStatus(importId, 'extracting');
        await stages.start('extracting');
        let parsed = await parseFile(filePath, fileType);
        let usedOcr = false;
        if (fileType === 'pdf' && looksScanned(parsed)) {
            if (!ocrAvailable()) throw notAvailable();
            parsed = await ocrPdf(filePath, { maxPages: Number(process.env.STATEMENT_MAX_PAGES) || 50 });
            usedOcr = true;
        }
        const extracted = extractTransactions(parsed.rows);
        if (extracted.transactions.length === 0) {
            throw new ApiError(422, 'No transactions could be found in this file. Is it a bank statement?', [{ code: 'NO_TRANSACTIONS' }]);
        }
        if (extracted.transactions.length > (Number(process.env.STATEMENT_MAX_ROWS) || 5000)) {
            throw new ApiError(413, 'This statement has too many transactions. Please upload a shorter period.', [{ code: 'TOO_MANY_ROWS' }]);
        }

        // The original file has now been read; remove it immediately.
        await removeFile(filePath);

        const t = extracted.transactions;
        const m = extracted.metadata;
        const expiresAt = new Date(Date.now() + STAGING_DAYS() * 86400_000);
        await StatementRow.insertMany(t.map((x) => ({
            importId, userId, index: x.sourceRow.index, sourceRef: x.sourceRow.ref,
            transactionDate: x.transactionDate, valueDate: x.valueDate,
            rawDescription: x.rawDescription, description: x.description,
            direction: x.direction, directionSource: x.directionSource,
            debitPaise: x.debitPaise, creditPaise: x.creditPaise, amountPaise: x.amountPaise, balancePaise: x.balancePaise,
            referenceNumber: x.referenceNumber, paymentMode: x.paymentMode, counterparty: x.counterparty,
            currency: x.currency, confidence: x.confidence, flags: x.flags,
            needsReview: x.confidence < 0.7 || x.flags.length > 0, reviewReasons: x.flags,
            selected: true, expiresAt,
        })), { ordered: true });

        const dates = t.map((x) => x.transactionDate).filter(Boolean).sort();
        await StatementImport.updateOne({ _id: importId }, { $set: {
            bankName: m.bankName, maskedAccountIdentifier: m.maskedAccount,
            statementPeriod: { start: m.periodStart || dates[0] || null, end: m.periodEnd || dates[dates.length - 1] || null },
            openingBalancePaise: m.openingBalancePaise, closingBalancePaise: m.closingBalancePaise,
            extractionStrategy: extracted.strategy, usedOcr,
            totalRecordsDetected: t.length,
            totalDebitPaise: t.reduce((s, x) => s + x.debitPaise, 0),
            totalCreditPaise: t.reduce((s, x) => s + x.creditPaise, 0),
            reviewRequiredCount: t.filter((x) => x.confidence < 0.7 || x.flags.length > 0).length,
        } });
        await stages.finish('extracting', 'done', `${t.length} records${extracted.skipped.length ? `, ${extracted.skipped.length} lines skipped` : ''}`);

        await runIntelligence({ importId, userId });

        await setStatus(importId, 'awaiting_confirmation');
        metrics.statementProcessingDuration.observe({ outcome: 'ok' }, (Date.now() - started) / 1000);
    } catch (err) {
        await removeFile(filePath);
        const known = err instanceof ApiError;
        if (!known) logger.error({ importId, message: err.message }, 'statement processing crashed'); // no file content in logs
        await StatementImport.updateOne({ _id: importId }, { $set: {
            processingStatus: 'failed',
            processingErrors: [{ code: err.details?.[0]?.code || 'PROCESSING_FAILED', message: known ? err.message : 'Something went wrong while reading this statement.' }],
        } });
        metrics.statementProcessingDuration.observe({ outcome: 'failed' }, (Date.now() - started) / 1000);
    }
};

// ─── Upload ────────────────────────────────────────────────────────────────

const createFromUpload = async (user, file, { aiConsent = false } = {}) => {
    if (process.env.STATEMENT_IMPORT_ENABLED === 'false') {
        await removeFile(file?.path);
        throw ApiError.serviceUnavailable('Statement import is turned off on this server.');
    }
    if (!file) throw ApiError.badRequest('Please choose a bank statement file to upload.');

    let fileType;
    try {
        ({ fileType } = await validateUpload({ filePath: file.path, originalName: file.originalname, mimeType: file.mimetype, size: file.size }));
    } catch (err) {
        await removeFile(file.path);
        metrics.statementUploads.inc({ file_type: 'unknown', outcome: 'rejected' });
        throw err;
    }

    const contentHash = crypto.createHash('sha256').update(await fs.readFile(file.path)).digest('hex');
    const sameFile = await StatementImport.findOne({ userId: user._id, contentHash, processingStatus: { $in: ['awaiting_confirmation', 'completed', 'partially_completed', 'importing'] } })
        .select('_id createdAt processingStatus').lean();

    const doc = await StatementImport.create({
        userId: user._id, originalFilename: displayName(file.originalname), fileType, fileSize: file.size,
        contentHash, processingStatus: 'validating',
        aiConsent: { given: Boolean(aiConsent), at: aiConsent ? new Date() : undefined },
        stages: [{ name: 'validating', status: 'done', startedAt: new Date(), finishedAt: new Date() }],
    });
    metrics.statementUploads.inc({ file_type: fileType, outcome: 'accepted' });

    const job = runWithTenant(LIVE, () => runLimited(() =>
        processStatement({ importId: doc._id, userId: user._id, filePath: file.path, fileType })
    ), String(user._id)).finally(() => inflight.delete(String(doc._id)));
    inflight.set(String(doc._id), job);

    return { statement: doc, alreadyUploaded: sameFile ? { statementId: sameFile._id, status: sameFile.processingStatus, uploadedAt: sameFile.createdAt } : null };
};

// ─── Read / delete ─────────────────────────────────────────────────────────

const getOwned = async (id) => {
    const doc = await StatementImport.findById(id);
    if (!doc) throw ApiError.notFound('Statement not found');
    return doc;
};

const list = async ({ page = 1, limit = 20 } = {}) => {
    const [total, items] = await Promise.all([
        StatementImport.countDocuments({}),
        StatementImport.find({}).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).select('-stages -contentHash').lean(),
    ]);
    return { items, pagination: { total, page, limit, pages: Math.ceil(total / limit) } };
};

const getStatus = async (id) => {
    const doc = await getOwned(id);
    return {
        id: doc._id, status: doc.processingStatus, stages: doc.stages, errors: doc.processingErrors,
        totalRecordsDetected: doc.totalRecordsDetected, finished: ['awaiting_confirmation', 'completed', 'partially_completed', 'failed', 'cancelled'].includes(doc.processingStatus),
    };
};

const getPreview = async (id, { page = 1, limit = 100, filter } = {}) => {
    const doc = await getOwned(id);
    const q = { importId: doc._id };
    if (filter === 'review') q.needsReview = true;
    if (filter === 'duplicates') q.duplicateStatus = { $ne: 'new' };
    if (filter === 'uncategorized') q.category = null;
    const [total, rows] = await Promise.all([
        StatementRow.countDocuments(q),
        StatementRow.find(q).sort({ index: 1 }).skip((page - 1) * limit).limit(limit).select('-userId -expiresAt -__v').lean(),
    ]);
    return { statement: doc, rows, pagination: { total, page, limit, pages: Math.ceil(total / limit) } };
};

const remove = async (id) => {
    const doc = await getOwned(id);
    if (doc.processingStatus === 'importing') throw ApiError.conflict('This statement is being imported right now. Please wait a moment.');
    await StatementRow.deleteMany({ importId: doc._id });
    await StatementImport.deleteOne({ _id: doc._id });
    return { deleted: true, note: 'Transactions already imported from this statement were kept in your ledger.' };
};

// If the server restarted mid-processing, those jobs are gone: mark them failed
// so the user sees a clear "try again" instead of an endless spinner.
const failStaleImports = async () => {
    const res = await runWithTenant(LIVE, () => require('../../../config/tenant').runUnscoped(() =>
        StatementImport.updateMany(
            { processingStatus: { $in: ['validating', 'extracting', 'categorizing', 'reviewing', 'importing'] }, updatedAt: { $lt: new Date(Date.now() - 10 * 60_000) } },
            { $set: { processingStatus: 'failed', processingErrors: [{ code: 'INTERRUPTED', message: 'Processing was interrupted by a server restart. Please upload the statement again.' }] } }
        )));
    return res.modifiedCount;
};

const waitForJob = (id) => inflight.get(String(id)) || Promise.resolve();
const waitForAllJobs = () => Promise.allSettled([...inflight.values()]);

module.exports = { createFromUpload, processStatement, runIntelligence, list, getStatus, getPreview, getOwned, remove, failStaleImports, waitForJob, waitForAllJobs };
