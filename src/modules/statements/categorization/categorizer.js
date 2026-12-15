const { INCOME_CATEGORIES, EXPENSE_CATEGORIES } = require('../../../models/Transaction');
const { TransactionCategoryMapping } = require('../../../models/TransactionCategoryMapping');
const classifier = require('../../../services/categorize.service');
const { applyRules } = require('./rules');
const { normalizedMerchant } = require('./merchant');
const { suggestWithGemini } = require('./gemini.categorizer');

// The categorisation pipeline, in priority order (first answer wins):
//   1. the user's own earlier choices (learned mappings)      source "merchant_map"
//   2. deterministic keyword rules (incl. transfer / refund)  source "rule"
//   3. ArthaGrid's on-server text classifier                  source "classifier"
//   4. Gemini, ONLY for what is still unknown and ONLY with consent   source "gemini"
//   5. otherwise: left uncategorised for the user
// Nothing here ever changes an amount, a date or a debit/credit direction.

// The classifier's scores are over-confident on names it has never seen (it gave a
// person's name "healthcare, 0.86" from letter fragments alone). For statements we
// therefore (a) require at least one WHOLE known word, and (b) accept it only from 0.7,
// asking for a human glance below 0.85.
const CLASSIFIER_ACCEPT_FROM = 0.7;
const CLASSIFIER_REVIEW_BELOW = 0.85;
const baseType = (dir) => (dir === 'credit' ? 'income' : 'expense');
const validCategory = (entryType, category) =>
    (entryType === 'income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES).includes(category);

const textOf = (row) => `${row.rawDescription || ''} ${row.counterparty || ''}`.trim();

// rows: plain objects (from .lean()). Returns [{ _id, set: {...fields} }].
const categorizeRows = async (rows, { userId, useAi = false, provider } = {}) => {
    const stats = { mapping: 0, rule: 0, classifier: 0, gemini: 0, uncategorized: 0, transfers: 0, refunds: 0, ai: null };
    const out = new Map();
    const put = (row, set) => { out.set(String(row._id), { _id: row._id, set: { ...(out.get(String(row._id))?.set || {}), ...set } }); };

    const mappings = new Map(
        (await TransactionCategoryMapping.find({ userId }).lean()).map((m) => [`${m.entryType}|${m.normalizedMerchant}`, m])
    );
    const { model } = await classifier.getModel();

    const needAi = [];
    for (const row of rows) {
        if (row.userEdited || row.category) continue;                 // never override a decision
        if (!row.direction) {                                          // direction unknown: do not guess a category
            put(row, { needsReview: true, reviewReasons: [...new Set([...(row.reviewReasons || []), 'direction_unknown'])] });
            continue;
        }
        const merchantKey = normalizedMerchant(row);
        const type = baseType(row.direction);
        const merchant = row.counterparty || merchantKey || null;
        const reasons = new Set(row.reviewReasons || []);

        // 1) user's learned mapping
        const learned = merchantKey && mappings.get(`${type}|${merchantKey}`);
        if (learned && validCategory(type, learned.category)) {
            put(row, { entryType: type, category: learned.category, categorySource: 'merchant_map', categoryConfidence: 0.98, merchant });
            stats.mapping += 1; continue;
        }

        // 2) rules
        const r = applyRules(textOf(row), row.direction);
        if (r) {
            const set = { entryType: r.entryType, categorySource: 'rule', categoryConfidence: r.confidence, categoryNote: r.note || null, merchant };
            if (r.entryType === 'transfer') { set.category = r.category; stats.transfers += 1; reasons.add('possible_transfer'); }
            else if (r.entryType === 'refund') {
                set.category = r.category || 'other_expense'; stats.refunds += 1; reasons.add('possible_refund');
                if (!r.category) reasons.add('refund_category_unknown');
            } else set.category = r.category;
            if (r.confidence < 0.7) reasons.add('low_confidence_category');
            set.reviewReasons = [...reasons]; set.needsReview = row.needsReview || reasons.size > 0;
            put(row, set);
            stats.rule += 1; continue;
        }

        // 3) on-server classifier (trained on seed examples + THIS user's ledger)
        const classifierText = `${merchant || ''} ${row.rawDescription || ''}`;
        const knowsAWord = classifier.featuresOf(classifierText).some((f) => f.startsWith('w:') && model.vocabulary.has(f));
        const p = knowsAWord ? classifier.predict(model, classifierText, type) : { suggestion: null };
        if (p.suggestion && p.suggestion.score >= CLASSIFIER_ACCEPT_FROM) {
            const low = p.suggestion.score < CLASSIFIER_REVIEW_BELOW;
            if (low) reasons.add('low_confidence_category');
            put(row, {
                entryType: type, category: p.suggestion.category, categorySource: 'classifier', categoryConfidence: p.suggestion.score, merchant,
                reviewReasons: [...reasons], needsReview: row.needsReview || low,
            });
            stats.classifier += 1; continue;
        }

        // 4) still unknown: candidate for Gemini
        needAi.push({ row, type, merchant });
    }

    if (needAi.length && useAi) {
        const { suggestions, stats: ai } = await suggestWithGemini(
            needAi.map((n) => ({ key: String(n.row._id), text: textOf(n.row), direction: n.row.direction })), { provider });
        stats.ai = ai;
        for (const n of needAi) {
            const s = suggestions.get(String(n.row._id));
            if (!s) continue;
            const reasons = new Set(n.row.reviewReasons || []);
            reasons.add('ai_suggested'); // an AI suggestion is always shown for a human glance
            if (s.review) reasons.add('low_confidence_category');
            if (s.entryType === 'transfer') reasons.add('possible_transfer');
            if (s.entryType === 'refund') reasons.add('possible_refund');
            put(n.row, {
                entryType: s.entryType, category: s.category || (n.row.direction === 'credit' ? 'other_income' : 'other_expense'),
                categorySource: 'gemini', categoryConfidence: s.confidence, categoryNote: s.note,
                merchant: s.merchant || n.merchant, isRecurring: s.isRecurring || n.row.isRecurring,
                paymentMode: n.row.paymentMode || (s.paymentMethod && s.paymentMethod !== 'OTHER' ? s.paymentMethod : null),
                reviewReasons: [...reasons], needsReview: true, // AI suggestions are always shown for a human glance
            });
            stats.gemini += 1;
        }
    }

    for (const n of needAi) {
        if (!out.has(String(n.row._id)) || !out.get(String(n.row._id)).set.category) {
            const reasons = new Set(n.row.reviewReasons || []); reasons.add('uncategorized');
            put(n.row, { entryType: n.type, merchant: n.merchant, needsReview: true, reviewReasons: [...reasons] });
            stats.uncategorized += 1;
        }
    }
    return { updates: [...out.values()], stats };
};

module.exports = { categorizeRows, validCategory, CLASSIFIER_REVIEW_BELOW };
