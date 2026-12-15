const { Transaction } = require('../../../models/Transaction');
const { normalizedMerchant } = require('./merchant');

// Recurring payment detection (subscriptions, rent, EMIs): the same merchant,
// about the same amount, at regular spacing. Looks at this statement AND the
// user's earlier ledger. Pure statistics; no AI.
const DAY = 86400_000;
const median = (a) => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// points: [{ ms, paise }] -> true when it repeats weekly or monthly with steady amounts
const looksRecurring = (points) => {
    if (points.length < 2) return false;
    const sorted = [...points].sort((a, b) => a.ms - b.ms);
    const gaps = sorted.slice(1).map((p, i) => (p.ms - sorted[i].ms) / DAY).filter((g) => g >= 1);
    if (!gaps.length) return false;
    const gap = median(gaps);
    const regular = (gap >= 6 && gap <= 8) || (gap >= 27 && gap <= 34) || (gap >= 85 && gap <= 95) || (gap >= 360 && gap <= 370);
    if (!regular) return false;
    const amt = median(sorted.map((p) => p.paise));
    const steady = sorted.every((p) => Math.abs(p.paise - amt) <= Math.max(amt * 0.1, 100)); // within 10% (or ₹1)
    return steady && (sorted.length >= 3 || sorted.length === 2); // two steady, regular payments is already a strong hint
};

const detectRecurring = async (rows) => {
    const debits = rows.filter((r) => r.direction === 'debit' && r.transactionDate);
    const groups = new Map();
    for (const r of debits) {
        const key = normalizedMerchant(r);
        if (!key) continue;
        (groups.get(key) || groups.set(key, []).get(key)).push({ row: r, ms: Date.parse(`${r.transactionDate}T12:00:00Z`), paise: r.amountPaise });
    }
    if (!groups.size) return [];

    const since = new Date(Date.now() - 400 * DAY);
    const ledger = await Transaction.find({ type: 'expense', isTransfer: { $ne: true }, date: { $gte: since } })
        .select('amount date merchant description').limit(5000).lean();
    const ledgerByKey = new Map();
    for (const t of ledger) {
        const key = normalizedMerchant({ description: t.merchant || t.description });
        if (key && groups.has(key)) (ledgerByKey.get(key) || ledgerByKey.set(key, []).get(key)).push({ ms: new Date(t.date).getTime(), paise: Math.round(t.amount * 100) });
    }

    const updates = [];
    for (const [key, items] of groups) {
        const points = [...items.map(({ ms, paise }) => ({ ms, paise })), ...(ledgerByKey.get(key) || [])];
        if (looksRecurring(points)) for (const it of items) updates.push({ _id: it.row._id, set: { isRecurring: true } });
    }
    return updates;
};

module.exports = { detectRecurring, looksRecurring };
