const { Transaction } = require('../../../models/Transaction');
const { StatementImport } = require('../../../models/StatementImport');
const { fingerprintText } = require('../extraction/descriptions');
const { assignFingerprints } = require('./fingerprint');
const { NOISE } = require('../categorization/merchant');

// Duplicate detection against what is ALREADY in the user's ledger.
//   exact    : same bank reference or fingerprint, and it came from the very same
//              file (or was typed in by hand) -> safe to skip
//   overlap  : same reference/fingerprint, but from an earlier, different statement
//              (overlapping periods)
//   probable : same direction + amount, nearby date, similar text. ONLY a suggestion:
//              the row is held back for the user to decide; nothing is discarded.
//   new      : nothing matches
// Rows in the same statement are never "duplicates" of each other.

const DAY = 86400_000;
const toMs = (iso) => Date.parse(`${iso}T12:00:00Z`);
// Words that say HOW money moved (UPI, NEFT, payment...) are ignored: they appear on every row.
const tokens = (t) => new Set(fingerprintText(t).split(' ').filter((w) => w.length >= 3 && !NOISE.has(w)));
const jaccard = (a, b) => {
    if (!a.size || !b.size) return 0;
    let inter = 0; for (const x of a) if (b.has(x)) inter += 1;
    return inter / (a.size + b.size - inter);
};
const paiseOf = (rupees) => Math.round(rupees * 100);
const typeOf = (direction) => (direction === 'credit' ? 'income' : 'expense');

const detectDuplicates = async (rows, { userId, accountScope, contentHash, windowDays = 2 }) => {
    const fps = assignFingerprints(rows, { userId, accountScope });
    const dated = rows.filter((r) => r.transactionDate && r.direction && r.amountPaise != null);
    const updates = new Map();
    const put = (r, set) => updates.set(String(r._id), { _id: r._id, set: { ...(updates.get(String(r._id))?.set || {}), ...set } });
    const stats = { exact: 0, overlap: 0, probable: 0, possibleTransferPairs: 0, fingerprints: fps.size };

    for (const r of rows) if (fps.has(String(r._id))) put(r, { fingerprint: fps.get(String(r._id)) });
    if (!dated.length) return { updates: [...updates.values()], stats };

    const refs = [...new Set(dated.map((r) => r.referenceNumber).filter(Boolean))];
    const min = Math.min(...dated.map((r) => toMs(r.transactionDate))) - windowDays * DAY;
    const max = Math.max(...dated.map((r) => toMs(r.transactionDate))) + windowDays * DAY;

    const existing = await Transaction.find({
        $or: [
            { fingerprint: { $in: [...fps.values()] } },
            ...(refs.length ? [{ sourceTransactionReference: { $in: refs } }] : []),
            { date: { $gte: new Date(min), $lte: new Date(max) } },
        ],
    }).select('amount type date description merchant source fingerprint sourceTransactionReference statementImportId accountIdentifier').lean();

    const importIds = [...new Set(existing.map((t) => t.statementImportId).filter(Boolean).map(String))];
    const sameFileImports = new Set(
        importIds.length ? (await StatementImport.find({ _id: { $in: importIds }, contentHash }).select('_id').lean()).map((s) => String(s._id)) : []
    );

    const byFp = new Map(existing.filter((t) => t.fingerprint).map((t) => [t.fingerprint, t]));
    const byRef = new Map();
    for (const t of existing) if (t.sourceTransactionReference) { const k = t.sourceTransactionReference; (byRef.get(k) || byRef.set(k, []).get(k)).push(t); }
    const used = new Set(); // one ledger record can explain only one statement row

    const mark = (r, kind, t, why) => {
        const fromEarlierStatement = t.source === 'bank_statement' && t.statementImportId;
        // probable stays probable. A reference/fingerprint match is "exact" when it is the same file
        // (or a hand-typed entry) and "overlap" when it came from an earlier, different statement.
        const status = kind === 'probable' ? 'probable'
            : fromEarlierStatement && !sameFileImports.has(String(t.statementImportId)) ? 'overlap' : 'exact';
        used.add(String(t._id));
        stats[status] += 1;
        put(r, {
            duplicateStatus: status, duplicateOfId: t._id, duplicateReason: why, selected: false,
            ...(status === 'probable' ? { needsReview: true, reviewReasons: [...new Set([...(r.reviewReasons || []), 'possible_duplicate'])] } : {}),
        });
    };

    // Levels 1 and 2: reference, then fingerprint.
    const unmatched = [];
    for (const r of dated) {
        const fpHit = byFp.get(fps.get(String(r._id)));
        if (fpHit && !used.has(String(fpHit._id))) { mark(r, 'exact', fpHit, 'The same transaction (date, amount and details) is already in your ledger.'); continue; }
        const refHit = r.referenceNumber && (byRef.get(r.referenceNumber) || []).find((t) => !used.has(String(t._id)) && paiseOf(t.amount) === r.amountPaise);
        if (refHit) { mark(r, 'exact', refHit, 'A transaction with the same bank reference and amount is already in your ledger.'); continue; }
        unmatched.push(r);
    }

    // Level 3: similarity candidates (flag only).
    for (const r of unmatched) {
        const rMs = toMs(r.transactionDate);
        const rTokens = tokens(`${r.rawDescription} ${r.counterparty || ''}`);
        let best = null;
        for (const t of existing) {
            if (used.has(String(t._id)) || t.type !== typeOf(r.direction) || paiseOf(t.amount) !== r.amountPaise) continue;
            const dayGap = Math.abs(new Date(t.date).getTime() - rMs) / DAY;
            if (dayGap > windowDays + 0.5) continue;
            const sim = jaccard(rTokens, tokens(`${t.merchant || ''} ${t.description || ''}`));
            const sameDayManual = t.source !== 'bank_statement' && dayGap < 1;
            if (sim >= 0.34 || sameDayManual) {
                const score = sim + (dayGap < 1 ? 0.2 : 0);
                if (!best || score > best.score) best = { t, score, sim };
            }
        }
        if (best) mark(r, 'probable', best.t, `Looks like an entry already in your ledger (same amount, ${best.t.source === 'bank_statement' ? 'earlier import' : 'entered by you'}${best.sim >= 0.34 ? ', similar details' : ', same day'}).`);
    }

    // Possible transfer pair: the same amount went the other way, on another account, around the same time.
    for (const r of dated) {
        if (updates.get(String(r._id))?.set.duplicateStatus && updates.get(String(r._id)).set.duplicateStatus !== 'new') continue;
        const rMs = toMs(r.transactionDate);
        const twin = existing.find((t) => t.type !== typeOf(r.direction) && paiseOf(t.amount) === r.amountPaise
            && t.accountIdentifier && accountScope && t.accountIdentifier !== accountScope
            && Math.abs(new Date(t.date).getTime() - rMs) / DAY <= windowDays + 0.5);
        if (twin) {
            stats.possibleTransferPairs += 1;
            put(r, { needsReview: true, reviewReasons: [...new Set([...(r.reviewReasons || []), 'possible_transfer_pair'])], categoryNote: r.categoryNote || 'The same amount moved the other way in another of your accounts — this may be a transfer.' });
        }
    }

    return { updates: [...updates.values()], stats };
};

module.exports = { detectDuplicates };
