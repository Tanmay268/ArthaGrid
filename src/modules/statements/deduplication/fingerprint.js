const crypto = require('crypto');
const { fingerprintText } = require('../extraction/descriptions');

// A fingerprint says "this is the same bank transaction", whichever statement
// it came from. It uses ONLY facts printed on the statement (date, amount,
// direction, narration letters, account) plus the user, so re-importing or
// overlapping statements produce the same fingerprint.
//
// Two genuinely identical payments on one day (two ₹100 coffees) must both be
// importable, so identical keys get an occurrence number: ...#1, ...#2.
const baseKey = (userId, accountScope, row) => [
    String(userId), accountScope || '-', row.transactionDate, row.direction, row.amountPaise,
    fingerprintText(row.rawDescription || row.description) || '-',
].join('|');

const assignFingerprints = (rows, { userId, accountScope }) => {
    const seen = new Map();
    const out = new Map();
    for (const r of [...rows].sort((a, b) => a.index - b.index)) {
        if (!r.transactionDate || !r.direction || r.amountPaise == null) continue;
        const key = baseKey(userId, accountScope, r);
        const n = (seen.get(key) || 0) + 1;
        seen.set(key, n);
        out.set(String(r._id), crypto.createHash('sha256').update(key).digest('hex').slice(0, 40) + `#${n}`);
    }
    return out;
};

module.exports = { assignFingerprints, baseKey };
