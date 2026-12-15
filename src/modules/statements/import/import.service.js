const mongoose = require('mongoose');
const { Transaction, INCOME_CATEGORIES, EXPENSE_CATEGORIES } = require('../../../models/Transaction');
const { StatementImport } = require('../../../models/StatementImport');
const { StatementRow } = require('../../../models/StatementRow');
const ApiError = require('../../../utils/ApiError');
const cache = require('../../../utils/cache');
const logger = require('../../../config/logger');
const metrics = require('../../../config/metrics');
const { toLedgerDate, parseDate } = require('../dates');
const approvals = require('../services/approval.service');
const { getOwned } = require('../services/statement.service');
const { requireReviewable } = require('../services/review.service');

// THE ONLY CODE THAT WRITES BANK-STATEMENT DATA INTO THE REAL LEDGER.
// (No AI agent can reach it: it needs the user's own login AND an approval
// that was created for exactly this selection.)
//
// WORKFLOW (docs/workflows.md W9):
//   1 request-approval : server freezes the exact selected rows into a hash, returns a summary + approval id
//   2 confirm          : approval is validated (owner, expiry, unused, same hash) and consumed atomically
//   3 lock             : statement flips to "importing" (a second import is refused)
//   4 revalidate       : every row is re-checked; invalid ones are skipped, never "fixed"
//   5 write            : rows are inserted; the unique fingerprint index makes repeats and races harmless
//   6 finish           : counts, status, cache cleared so dashboards update

const selectable = (rows) => rows.filter((r) => r.selected && !r.excluded && !r.imported && r.direction && r.transactionDate && r.amountPaise > 0);

// What the approval covers. If any of these change after the user looked, the approval is void.
const payloadOf = (rows) => selectable(rows).sort((a, b) => a.index - b.index).map((r) => [
    String(r._id), r.index, r.transactionDate, r.direction, r.amountPaise, r.entryType, r.category, r.description, r.fingerprint,
]);

const loadRows = (importId) => StatementRow.find({ importId }).sort({ index: 1 }).lean();

const requestApproval = async (statementId, user) => {
    const doc = await getOwned(statementId);
    requireReviewable(doc);
    const rows = await loadRows(doc._id);
    const chosen = selectable(rows);
    if (!chosen.length) throw ApiError.badRequest('Nothing is selected to import. Select at least one valid transaction.');

    const summary = {
        willCreate: chosen.length,
        debitPaise: chosen.reduce((s, r) => s + (r.direction === 'debit' ? r.amountPaise : 0), 0),
        creditPaise: chosen.reduce((s, r) => s + (r.direction === 'credit' ? r.amountPaise : 0), 0),
        uncategorized: chosen.filter((r) => !r.category).length,
        overridingDuplicates: chosen.filter((r) => r.duplicateStatus !== 'new').length,
        transfers: chosen.filter((r) => r.entryType === 'transfer').length,
        refunds: chosen.filter((r) => r.entryType === 'refund').length,
        notImported: rows.length - chosen.length,
    };
    const approval = await approvals.create({ userId: user._id, kind: 'statement_import', resourceId: doc._id, payload: payloadOf(rows), summary });
    return { approvalId: approval._id, expiresAt: approval.expiresAt, summary, notice: 'Review the numbers, then confirm. This approval is valid only for exactly this selection.' };
};

const toTransaction = (row, doc, userId) => {
    const direction = row.direction;
    const entryType = row.entryType || (direction === 'credit' ? 'income' : 'expense');
    const isTransfer = entryType === 'transfer';
    const isRefund = entryType === 'refund';
    const type = isRefund ? 'income' : isTransfer ? (direction === 'credit' ? 'income' : 'expense') : entryType;
    const fallbackCategory = type === 'income' && !isRefund ? 'other_income' : 'other_expense';
    return {
        amount: row.amountPaise / 100, // paise -> rupees, the only place a division happens
        type, category: row.category || fallbackCategory,
        merchant: (row.merchant || row.counterparty || null)?.slice(0, 100) || null,
        date: toLedgerDate(row.transactionDate),
        description: (row.description || row.rawDescription || '').slice(0, 500),
        createdBy: userId,
        source: 'bank_statement', kind: isTransfer ? 'transfer' : isRefund ? 'refund' : 'regular', isTransfer,
        statementImportId: doc._id, sourceTransactionReference: row.referenceNumber || null,
        accountIdentifier: doc.maskedAccountIdentifier || null, fingerprint: row.fingerprint || null, importedAt: new Date(),
        categorySource: row.userEdited && row.categorySource === 'user' ? 'user' : (row.categorySource || 'manual'),
        reviewStatus: row.category ? 'approved' : 'needs_review',
    };
};

// Final checks, performed again at import time. A row that fails is skipped with a reason; never repaired.
const revalidate = (row) => {
    if (!parseDate(row.transactionDate)) return 'invalid_date';
    if (!Number.isSafeInteger(row.amountPaise) || row.amountPaise <= 0) return 'invalid_amount';
    if (!['debit', 'credit'].includes(row.direction)) return 'unknown_direction';
    const entryType = row.entryType || (row.direction === 'credit' ? 'income' : 'expense');
    if (row.category && entryType !== 'transfer') {
        const list = entryType === 'income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
        if (!list.includes(row.category)) return 'invalid_category';
    }
    if (entryType === 'income' && row.direction === 'debit') return 'type_direction_conflict';
    if (entryType === 'expense' && row.direction === 'credit') return 'type_direction_conflict';
    return null;
};

const confirmImport = async (statementId, user, { approvalId }) => {
    const doc = await getOwned(statementId);
    requireReviewable(doc);
    const rows = await loadRows(doc._id);

    // 2) approval: owner, unexpired, unused, exactly this selection
    await approvals.consume({ approvalId, userId: user._id, kind: 'statement_import', resourceId: doc._id, payload: payloadOf(rows) });

    // 3) lock (atomic): only one import can run for a statement
    const locked = await StatementImport.findOneAndUpdate(
        { _id: doc._id, processingStatus: { $in: ['awaiting_confirmation', 'partially_completed'] } },
        { $set: { processingStatus: 'importing' } }, { returnDocument: 'after' });
    if (!locked) throw ApiError.conflict('This statement is already being imported.');

    const started = Date.now();
    const result = { imported: 0, skipped: [], totalDebitPaise: 0, totalCreditPaise: 0 };
    try {
        let todo = selectable(rows);

        // 4) revalidate
        const valid = [];
        for (const r of todo) {
            const problem = revalidate(r);
            if (problem) result.skipped.push({ index: r.index, reason: problem }); else valid.push(r);
        }

        // 4b) recheck duplicates: someone may have imported an overlapping statement since the preview
        const fps = valid.map((r) => r.fingerprint).filter(Boolean);
        const taken = new Set(fps.length ? (await Transaction.find({ fingerprint: { $in: fps } }).select('fingerprint').lean()).map((t) => t.fingerprint) : []);
        const fresh = valid.filter((r) => {
            if (r.fingerprint && taken.has(r.fingerprint)) { result.skipped.push({ index: r.index, reason: 'already_in_ledger' }); return false; }
            return true;
        });

        // 5) write. Each new record gets its id up front, so we always know exactly which rows landed.
        //    ordered:false + the unique (user, fingerprint) index = a race or a repeat can never double-insert.
        const docs = fresh.map((r) => ({ _id: new mongoose.Types.ObjectId(), ...toTransaction(r, locked, user._id) }));
        const landed = new Set();
        if (docs.length) {
            try {
                (await Transaction.insertMany(docs, { ordered: false })).forEach((t) => landed.add(String(t._id)));
            } catch (err) {
                const partial = err.insertedDocs || err.results?.filter?.((x) => x?._id) || null;
                if (!partial && !err.writeErrors) throw err; // a real failure, not a per-row one
                (err.insertedDocs || []).forEach((t) => landed.add(String(t._id)));
                for (const we of err.writeErrors || []) {
                    const code = we.code ?? we.err?.code;
                    const idx = we.index ?? we.err?.index;
                    result.skipped.push({ index: fresh[idx]?.index, reason: code === 11000 ? 'already_in_ledger' : 'write_failed' });
                }
            }
        }
        const bulk = [];
        fresh.forEach((r, i) => {
            if (!landed.has(String(docs[i]._id))) return;
            result.imported += 1;
            if (r.direction === 'debit') result.totalDebitPaise += r.amountPaise; else result.totalCreditPaise += r.amountPaise;
            bulk.push({ updateOne: { filter: { _id: r._id }, update: { $set: { imported: true, importedTransactionId: docs[i]._id, selected: false } } } });
        });
        if (bulk.length) await StatementRow.bulkWrite(bulk);

        // 6) finish
        cache.clear(); // dashboards, analytics and the category model see the new data straight away
        const remaining = (await StatementRow.countDocuments({ importId: doc._id, selected: true, imported: false, excluded: false }));
        // "already in your ledger" is a normal outcome of overlapping statements, not a failure.
        const status = result.skipped.some((x) => x.reason !== 'already_in_ledger') ? 'partially_completed' : 'completed';
        await StatementImport.updateOne({ _id: doc._id }, { $set: {
            processingStatus: status,
            totalRecordsImported: (locked.totalRecordsImported || 0) + result.imported,
            importSummary: { imported: result.imported, skipped: result.skipped.slice(0, 200), importedAt: new Date(), totalDebitPaise: result.totalDebitPaise, totalCreditPaise: result.totalCreditPaise },
        } });
        // The staged rows are no longer needed: keep them one more day, then they vanish.
        await StatementRow.updateMany({ importId: doc._id }, { $set: { expiresAt: new Date(Date.now() + 24 * 3600_000) } });
        metrics.statementImports.inc({ outcome: status });
        logger.info({ importId: String(doc._id), imported: result.imported, skipped: result.skipped.length, ms: Date.now() - started }, 'statement import finished');
        return { status, ...result, remainingSelected: remaining };
    } catch (err) {
        await StatementImport.updateOne({ _id: doc._id }, { $set: { processingStatus: 'partially_completed', processingErrors: [{ code: 'IMPORT_INTERRUPTED', message: 'The import was interrupted. Nothing is lost: review and import again to continue; already-imported rows are skipped.' }] } });
        metrics.statementImports.inc({ outcome: 'failed' });
        throw err;
    }
};

module.exports = { requestApproval, confirmImport, payloadOf, revalidate, toTransaction };
