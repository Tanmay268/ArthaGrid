const { StatementImport } = require('../../../models/StatementImport');
const { StatementRow } = require('../../../models/StatementRow');
const { TransactionCategoryMapping } = require('../../../models/TransactionCategoryMapping');
const { INCOME_CATEGORIES, EXPENSE_CATEGORIES } = require('../../../models/Transaction');
const ApiError = require('../../../utils/ApiError');
const { parseDate } = require('../dates');
const { normalizedMerchant } = require('../categorization/merchant');
const { getOwned } = require('./statement.service');

// The review screen's back end: edit a row, change what is selected, see the summary.
// WHAT THE USER MAY CHANGE: date, description, category, type (income/expense/transfer/refund),
// selection, exclusion, and the debit/credit direction ONLY when it could not be read.
// WHAT NOBODY MAY CHANGE HERE: amounts and balances (they come from the statement; if one is
// wrong, exclude the row and add it by hand).

const REVIEWABLE = ['awaiting_confirmation', 'partially_completed'];
const requireReviewable = (doc) => {
    if (!REVIEWABLE.includes(doc.processingStatus)) {
        throw ApiError.conflict(`This statement can't be edited while it is "${doc.processingStatus}".`);
    }
};

const categoriesFor = (entryType) => (entryType === 'income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES);
const dirOfType = (entryType, direction) => {
    if (entryType === 'income' && direction === 'debit') return false;
    if (entryType === 'expense' && direction === 'credit') return false;
    if (entryType === 'refund' && direction === 'debit') return false;
    return true;
};

const summarize = (rows) => {
    const valid = (r) => r.direction && r.transactionDate && r.amountPaise > 0;
    const chosen = rows.filter((r) => r.selected && !r.excluded && !r.imported && valid(r));
    return {
        totalDetected: rows.length,
        validNew: rows.filter((r) => valid(r) && r.duplicateStatus === 'new').length,
        potentialDuplicates: rows.filter((r) => r.duplicateStatus !== 'new').length,
        needReview: rows.filter((r) => r.needsReview && !r.excluded).length,
        uncategorized: rows.filter((r) => !r.category && !r.excluded).length,
        selected: chosen.length,
        excluded: rows.filter((r) => r.excluded).length,
        alreadyImported: rows.filter((r) => r.imported).length,
        totalDebitPaise: rows.reduce((s, r) => s + (r.direction === 'debit' ? r.amountPaise : 0), 0),
        totalCreditPaise: rows.reduce((s, r) => s + (r.direction === 'credit' ? r.amountPaise : 0), 0),
        selectedDebitPaise: chosen.reduce((s, r) => s + (r.direction === 'debit' ? r.amountPaise : 0), 0),
        selectedCreditPaise: chosen.reduce((s, r) => s + (r.direction === 'credit' ? r.amountPaise : 0), 0),
    };
};

const getSummary = async (statementId) => {
    const doc = await getOwned(statementId);
    const rows = await StatementRow.find({ importId: doc._id }).lean();
    return { statement: { id: doc._id, status: doc.processingStatus, reconciliation: doc.reconciliation }, ...summarize(rows) };
};

const editRow = async (statementId, rowId, patch) => {
    const doc = await getOwned(statementId);
    requireReviewable(doc);
    const row = await StatementRow.findOne({ _id: rowId, importId: doc._id });
    if (!row) throw ApiError.notFound('Row not found');
    if (row.imported) throw ApiError.conflict('This transaction has already been imported.');

    const set = {};
    if (patch.transactionDate !== undefined) {
        const d = parseDate(patch.transactionDate);
        if (!d) throw ApiError.badRequest('That date is not valid. Use YYYY-MM-DD.');
        set.transactionDate = d;
    }
    if (patch.description !== undefined) set.description = patch.description.replace(/\s+/g, ' ').trim();

    if (patch.direction !== undefined) {
        if (row.direction) throw ApiError.badRequest('The debit/credit direction was read from your statement and cannot be changed. Exclude this row if it is wrong.');
        if (!row.amountPaise) throw ApiError.badRequest('This row has no readable amount, so it cannot be imported.');
        Object.assign(set, {
            direction: patch.direction, directionSource: 'user',
            debitPaise: patch.direction === 'debit' ? row.amountPaise : 0, creditPaise: patch.direction === 'credit' ? row.amountPaise : 0,
        });
    }

    const direction = set.direction || row.direction;
    const entryType = patch.entryType ?? row.entryType ?? (direction === 'credit' ? 'income' : direction === 'debit' ? 'expense' : null);
    if (patch.entryType !== undefined || patch.category !== undefined) {
        if (!direction) throw ApiError.badRequest('Set whether this row is money in or out first.');
        if (!dirOfType(entryType, direction)) throw ApiError.badRequest(`A ${direction} cannot be "${entryType}".`);
        const category = patch.category ?? row.category;
        if (entryType !== 'transfer' && category && !categoriesFor(entryType === 'refund' ? 'expense' : entryType).includes(category)) {
            throw ApiError.badRequest(`"${category}" is not a valid category for ${entryType}.`);
        }
        set.entryType = entryType;
        if (patch.category !== undefined) { set.category = patch.category; set.categorySource = 'user'; set.categoryConfidence = 1; }
        else if (entryType === 'transfer') set.category = direction === 'credit' ? 'other_income' : 'other_expense';
        else if (patch.entryType !== undefined && row.category && !categoriesFor(entryType === 'refund' ? 'expense' : entryType).includes(row.category)) set.category = null;
    }

    if (patch.excluded !== undefined) { set.excluded = patch.excluded; if (patch.excluded) set.selected = false; }
    if (patch.selected !== undefined) {
        if (patch.selected && (set.excluded ?? row.excluded)) throw ApiError.badRequest('Un-exclude this row before selecting it.');
        if (patch.selected && !(direction && (set.transactionDate || row.transactionDate))) throw ApiError.badRequest('This row cannot be selected until its date and direction are known.');
        set.selected = patch.selected;
    }

    set.userEdited = true;
    // The user has looked at this row, so its soft warnings are resolved. A *hard* problem
    // (no direction/date) stays until fixed.
    const finalDirection = set.direction || row.direction;
    set.needsReview = !finalDirection;
    set.reviewReasons = finalDirection ? [] : ['direction_unknown'];

    const updated = await StatementRow.findOneAndUpdate({ _id: row._id }, { $set: set }, { returnDocument: 'after' }).lean();

    // Learn: "this merchant -> this category" for the next statement (only this user).
    if (patch.category !== undefined && updated.entryType && ['income', 'expense'].includes(updated.entryType)) {
        const key = normalizedMerchant(updated);
        if (key) {
            await TransactionCategoryMapping.updateOne(
                { userId: doc.userId, normalizedMerchant: key, entryType: updated.entryType },
                { $set: { category: patch.category }, $inc: { timesConfirmed: 1 } },
                { upsert: true });
        }
    }
    const { userId, expiresAt, __v, ...safe } = updated;
    return safe;
};

const setSelection = async (statementId, { mode }) => {
    const doc = await getOwned(statementId);
    requireReviewable(doc);
    const base = { importId: doc._id, imported: false, excluded: false };
    if (mode === 'none') await StatementRow.updateMany(base, { $set: { selected: false } });
    else {
        // "all valid": readable, and not a held-back duplicate (those need a conscious choice per row)
        await StatementRow.updateMany({ ...base, direction: { $ne: null }, transactionDate: { $ne: null }, duplicateStatus: 'new' }, { $set: { selected: true } });
    }
    return getSummary(statementId);
};

// Re-runs the intelligence steps on the staged rows (e.g. after giving AI consent).
// Rows the user already touched are left alone.
const reprocess = async (statementId, { aiConsent } = {}) => {
    const doc = await getOwned(statementId);
    requireReviewable(doc);
    if (aiConsent !== undefined) await StatementImport.updateOne({ _id: doc._id }, { $set: { aiConsent: { given: Boolean(aiConsent), at: aiConsent ? new Date() : undefined } } });
    await StatementImport.updateOne({ _id: doc._id }, { $pull: { stages: { name: { $in: ['reconciling', 'categorizing', 'checking_duplicates', 'preparing_preview'] } } } });
    await StatementRow.updateMany({ importId: doc._id, userEdited: false, imported: false }, {
        $set: { category: null, categorySource: null, categoryConfidence: null, categoryNote: null, entryType: null, duplicateStatus: 'new', duplicateOfId: null, duplicateReason: null, reconcileStatus: 'unchecked', needsReview: false, reviewReasons: [], selected: true },
    });
    const { runIntelligence } = require('./statement.service');
    await runIntelligence({ importId: doc._id, userId: doc.userId });
    return getSummary(statementId);
};

module.exports = { editRow, setSelection, getSummary, summarize, reprocess, requireReviewable };
