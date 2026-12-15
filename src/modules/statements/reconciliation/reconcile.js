// Balance reconciliation: does   previous balance + credit - debit = this balance
// hold for every row? It only ever CHECKS and FLAGS. It never edits an amount to
// make the numbers fit (the one thing it may fill in is a missing debit/credit
// direction, and only when the balance change proves it).
//
// rows: StatementRow-like objects, any order. opening/closing: paise or null.
// Returns { status, checked, mismatches, notes, updates: [{ _id, set }] }
//   status: 'unavailable' (no running balances to check)
//           'passed' | 'partial' (some rows fail) | 'failed' (none hold)

const reconcile = (rows, { openingPaise = null, closingPaise = null } = {}) => {
    const byIndex = [...rows].sort((a, b) => a.index - b.index);
    const withBal = byIndex.filter((r) => r.balancePaise !== null && r.balancePaise !== undefined);
    const result = { status: 'unavailable', checked: 0, mismatches: 0, notes: [], updates: [] };
    if (withBal.length < 2) {
        result.notes.push('This statement has no running balance column, so balances could not be checked.');
        return result;
    }

    const signed = (r) => (r.direction === 'credit' ? r.amountPaise : r.direction === 'debit' ? -r.amountPaise : null);

    // Which way does the statement run? Count how many neighbouring pairs fit each direction.
    let asc = 0; let desc = 0;
    for (let i = 1; i < byIndex.length; i++) {
        const a = byIndex[i - 1]; const b = byIndex[i];
        if (a.balancePaise == null || b.balancePaise == null) continue;
        if (signed(b) !== null && a.balancePaise + signed(b) === b.balancePaise) asc += 1;
        if (signed(a) !== null && b.balancePaise + signed(a) === a.balancePaise) desc += 1;
    }
    const chronological = desc > asc ? [...byIndex].reverse() : byIndex;
    const order = desc > asc ? 'newest-first' : 'oldest-first';

    const upd = new Map();
    const set = (r, fields) => upd.set(String(r._id), { _id: r._id, set: { ...(upd.get(String(r._id))?.set || {}), ...fields } });

    // Fill in a missing direction only when the balance change proves it.
    for (let i = 1; i < chronological.length; i++) {
        const prev = chronological[i - 1]; const cur = chronological[i];
        if (cur.direction || cur.amountPaise == null || prev.balancePaise == null || cur.balancePaise == null) continue;
        const delta = cur.balancePaise - prev.balancePaise;
        const dir = delta === cur.amountPaise ? 'credit' : delta === -cur.amountPaise ? 'debit' : null;
        if (!dir) continue;
        cur.direction = dir; // local copy, so the checks below see it
        set(cur, {
            direction: dir, directionSource: 'balance',
            debitPaise: dir === 'debit' ? cur.amountPaise : 0, creditPaise: dir === 'credit' ? cur.amountPaise : 0,
            confidence: 0.9,
            reviewReasons: (cur.reviewReasons || []).filter((x) => x !== 'direction_unknown'),
        });
    }

    // Check every consecutive pair that has what it needs.
    let ok = 0; let bad = 0;
    for (let i = 1; i < chronological.length; i++) {
        const prev = chronological[i - 1]; const cur = chronological[i];
        const s = signed(cur);
        if (prev.balancePaise == null || cur.balancePaise == null || s === null) continue;
        if (prev.balancePaise + s === cur.balancePaise) { ok += 1; set(cur, { reconcileStatus: 'ok' }); }
        else {
            bad += 1;
            const gap = cur.balancePaise - (prev.balancePaise + s);
            set(cur, {
                reconcileStatus: 'mismatch', needsReview: true,
                reviewReasons: [...new Set([...(upd.get(String(cur._id))?.set.reviewReasons || cur.reviewReasons || []), 'balance_mismatch'])],
            });
            result.notes.push(`Row ${cur.index}: balance is off by ₹${(Math.abs(gap) / 100).toFixed(2)}${gap > 0 ? ' (money seems to be missing from the debits, or a credit row is missing)' : ' (an extra debit or a missing credit row)'}.`);
        }
    }

    // Opening and closing balance.
    const first = chronological[0]; const last = chronological[chronological.length - 1];
    if (openingPaise != null && first.balancePaise != null && signed(first) !== null) {
        if (openingPaise + signed(first) === first.balancePaise) ok += 1;
        else { bad += 1; set(first, { reconcileStatus: 'mismatch', needsReview: true, reviewReasons: [...new Set([...(first.reviewReasons || []), 'balance_mismatch'])] }); result.notes.push(`Row ${first.index}: does not follow from the opening balance.`); }
    }
    if (closingPaise != null && last.balancePaise != null) {
        if (last.balancePaise === closingPaise) ok += 1;
        else { bad += 1; result.notes.push('The last running balance does not equal the statement closing balance.'); }
    }

    result.checked = ok + bad;
    result.mismatches = bad;
    result.status = result.checked === 0 ? 'unavailable' : bad === 0 ? 'passed' : ok === 0 ? 'failed' : 'partial';
    if (result.status === 'unavailable') result.notes.push('Balances were present but could not be matched to transactions.');
    if (order === 'newest-first') result.notes.unshift('This statement lists the newest transaction first; it was checked in date order.');
    result.updates = [...upd.values()];
    return result;
};

module.exports = { reconcile };
