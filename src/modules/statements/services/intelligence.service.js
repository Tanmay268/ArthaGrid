const { StatementRow } = require('../../../models/StatementRow');
const { StatementImport } = require('../../../models/StatementImport');
const metrics = require('../../../config/metrics');
const { aiStatus } = require('../../ai/providers/provider.factory');
const { reconcile } = require('../reconciliation/reconcile');
const { categorizeRows } = require('../categorization/categorizer');
const { detectRecurring } = require('../categorization/recurring');
const { detectDuplicates } = require('../deduplication/detect');

// The ordered "intelligence" steps that run after raw extraction.
// WORKFLOW (docs/workflows.md W4):
//   1 reconcile   — check running balances; fill a missing debit/credit only when the balance proves it
//   2 categorise  — user mappings -> rules -> classifier -> (consented) Gemini
//   3 duplicates  — reference / fingerprint / similarity against the existing ledger
//   4 preview     — final review flags and summary counts
// A step that fails is skipped (see statement.service.js); the user can still review by hand.
// Gemini is only ever used inside step 2, and only if the user agreed.

const loadRows = (importId) => StatementRow.find({ importId }).sort({ index: 1 }).lean();

const apply = async (userId, updates) => {
    if (!updates.length) return;
    await StatementRow.bulkWrite(updates.map((u) => ({
        updateOne: { filter: { _id: u._id, userId }, update: { $set: u.set } },
    })));
};

const steps = [
    {
        name: 'reconciling', status: 'categorizing',
        async run({ importId, userId }) {
            const [rows, imp] = await Promise.all([loadRows(importId), StatementImport.findById(importId).lean()]);
            const r = reconcile(rows, { openingPaise: imp.openingBalancePaise, closingPaise: imp.closingBalancePaise });
            await apply(userId, r.updates);
            await StatementImport.updateOne({ _id: importId }, { $set: { reconciliation: { status: r.status, checked: r.checked, mismatches: r.mismatches, notes: r.notes.slice(0, 20) } } });
            return `balance check: ${r.status}${r.checked ? ` (${r.checked} checks, ${r.mismatches} mismatches)` : ''}`;
        },
    },
    {
        name: 'categorizing', status: 'categorizing',
        async run({ importId, userId }) {
            const [rows, imp] = await Promise.all([loadRows(importId), StatementImport.findById(importId).lean()]);
            const useAi = Boolean(imp.aiConsent?.given) && aiStatus().enabled;
            const { updates, stats } = await categorizeRows(rows, { userId, useAi });
            await apply(userId, updates);
            await StatementImport.updateOne({ _id: importId }, { $set: { aiCategorized: stats.gemini } });
            const recurring = await detectRecurring(await loadRows(importId));
            await apply(userId, recurring);
            const ai = imp.aiConsent?.given
                ? (useAi ? `AI used for ${stats.gemini} rows${stats.ai?.stoppedBecause ? ` (stopped: ${stats.ai.stoppedBecause})` : ''}` : 'AI consent given but AI is unavailable')
                : 'AI not used (no consent)';
            return `rules ${stats.rule}, learned ${stats.mapping}, classifier ${stats.classifier}, ${ai}, uncategorized ${stats.uncategorized}`;
        },
    },
    {
        name: 'checking_duplicates', status: 'reviewing',
        async run({ importId, userId }) {
            const [rows, imp] = await Promise.all([loadRows(importId), StatementImport.findById(importId).lean()]);
            const { updates, stats } = await detectDuplicates(rows, { userId, accountScope: imp.maskedAccountIdentifier, contentHash: imp.contentHash });
            await apply(userId, updates);
            for (const kind of ['exact', 'overlap', 'probable']) if (stats[kind]) metrics.statementDuplicates.inc({ kind }, stats[kind]);
            return `exact ${stats.exact}, overlapping ${stats.overlap}, probable ${stats.probable}`;
        },
    },
    {
        name: 'preparing_preview', status: 'reviewing',
        async run({ importId, userId }) {
            const rows = await loadRows(importId);
            const updates = rows.map((r) => {
                const reasons = new Set(r.reviewReasons || []);
                if (!r.direction) reasons.add('direction_unknown');
                if (r.confidence != null && r.confidence < 0.7) reasons.add('low_extraction_confidence');
                const set = { needsReview: reasons.size > 0, reviewReasons: [...reasons] };
                if (!r.direction || !r.transactionDate) set.selected = false; // cannot be imported until fixed
                return { _id: r._id, set };
            });
            await apply(userId, updates);
            const fresh = await loadRows(importId);
            await StatementImport.updateOne({ _id: importId }, { $set: {
                duplicateCount: fresh.filter((r) => r.duplicateStatus !== 'new').length,
                reviewRequiredCount: fresh.filter((r) => r.needsReview).length,
            } });
            return `${fresh.filter((r) => r.needsReview).length} rows need a look`;
        },
    },
];

module.exports = { steps };
