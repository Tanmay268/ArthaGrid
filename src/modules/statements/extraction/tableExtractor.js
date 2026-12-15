const { parseAmount } = require('../money');
const { parseDate } = require('../dates');
const { detectBank } = require('./banks');
const { readMetadata } = require('./metadata');
const { paymentMode, extractReference, counterparty, normalizeDescription } = require('./descriptions');

// Turns a raw grid (rows of cells) into normalized transactions.
// Strategy:
//   1. find the header row and map columns by NAME  (works for any bank that
//      uses recognisable column names, in any column order)
//   2. if no header is found, use the FALLBACK line-based strategy and mark
//      every record "needs review"
// Nothing here guesses money: if a value can't be read exactly, it is flagged.

const SYNONYMS = {
    valueDate: ['value date', 'value dt', 'val date'],
    date: ['date', 'txn date', 'transaction date', 'tran date', 'posting date', 'post date', 'trans date'],
    description: ['description', 'narration', 'particulars', 'details', 'transaction details', 'transaction remarks', 'remarks', 'transaction description'],
    debit: ['debit', 'debits', 'withdrawal', 'withdrawals', 'withdrawal amt', 'withdrawal amount', 'debit amount', 'dr amount', 'dr', 'paid out', 'money out'],
    credit: ['credit', 'credits', 'deposit', 'deposits', 'deposit amt', 'deposit amount', 'credit amount', 'cr amount', 'cr', 'paid in', 'money in'],
    drcr: ['dr cr', 'cr dr', 'debit credit', 'type', 'transaction type', 'txn type'],
    amount: ['amount', 'transaction amount', 'txn amount', 'amt'],
    balance: ['balance', 'closing balance', 'running balance', 'available balance', 'bal'],
    reference: ['ref no', 'reference no', 'reference', 'chq ref no', 'cheque no', 'chq no', 'utr', 'transaction id', 'txn id', 'ref no cheque no', 'chq number', 'reference number'],
};
const ROLE_ORDER = ['valueDate', 'drcr', 'debit', 'credit', 'amount', 'balance', 'reference', 'description', 'date'];

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const isNumericText = (t) => parseAmount(t) !== null;

// Which role does a header cell name? Exact synonym wins; otherwise the longest
// synonym contained in the text ("withdrawal amt dr" -> debit).
const roleOf = (text, extra = {}) => {
    const n = norm(text);
    if (!n) return null;
    let best = null;
    for (const role of ROLE_ORDER) {
        const syns = [...SYNONYMS[role], ...(extra[role] || [])];
        for (const s of syns) {
            if (n === s) return role;
            if (s.length >= 3 && (` ${n} `).includes(` ${s} `) && (!best || s.length > best.len)) best = { role, len: s.length };
        }
    }
    return best ? best.role : null;
};

const findHeader = (rows, extra) => {
    for (let i = 0; i < Math.min(rows.length, 80); i++) {
        const roles = new Map(); // role -> cell index
        rows[i].cells.forEach((c, idx) => {
            const r = typeof c.text === 'string' ? roleOf(c.text, extra) : null;
            if (r && !roles.has(r)) roles.set(r, idx);
        });
        const hasMoney = roles.has('debit') || roles.has('credit') || roles.has('amount');
        if (roles.has('date') && hasMoney && roles.size >= 3) return { index: i, roles };
    }
    return null;
};

// Which column does a data cell belong to? PDF cells carry x positions; others use the index.
const assignColumns = (row, header, headerRow) => {
    const out = {};
    const hasX = headerRow.cells.every((c) => c.x0 !== undefined);
    if (!hasX) {
        for (const [role, idx] of header.roles) out[role] = row.cells[idx]?.text ?? '';
        return out;
    }
    const cols = [...header.roles].map(([role, idx]) => ({ role, ...headerRow.cells[idx] }));
    for (const cell of row.cells) {
        const numeric = isNumericText(cell.text) && !/^\d{1,2}[-/. ]\d{1,2}[-/. ]\d{2,4}$/.test(String(cell.text));
        let best = null;
        for (const col of cols) {
            const d = numeric && ['debit', 'credit', 'amount', 'balance'].includes(col.role) ? Math.abs(cell.x1 - col.x1) : Math.abs(cell.x0 - col.x0);
            if (!best || d < best.d) best = { d, role: col.role };
        }
        if (best) out[best.role] = out[best.role] ? `${out[best.role]} ${cell.text}` : cell.text;
    }
    return out;
};

const direction = (cols) => {
    const debit = cols.debit !== undefined ? parseAmount(cols.debit) : null;
    const credit = cols.credit !== undefined ? parseAmount(cols.credit) : null;
    const d = debit && debit.paise > 0;
    const c = credit && credit.paise > 0;
    if (d && c) return { dir: null, paise: null, source: 'ambiguous', flags: ['both_debit_and_credit'] };
    if (d) return { dir: 'debit', paise: debit.paise, source: 'column' };
    if (c) return { dir: 'credit', paise: credit.paise, source: 'column' };
    if (cols.amount !== undefined) {
        const amt = parseAmount(cols.amount);
        if (amt && amt.paise > 0) {
            const mark = String(cols.drcr ?? '').trim().toLowerCase();
            if (/^(dr|debit|d|w|wdl)\b/.test(mark)) return { dir: 'debit', paise: amt.paise, source: 'indicator' };
            if (/^(cr|credit|c|dep)\b/.test(mark)) return { dir: 'credit', paise: amt.paise, source: 'indicator' };
            if (amt.indicator) return { dir: amt.indicator === 'dr' ? 'debit' : 'credit', paise: amt.paise, source: 'indicator' };
            if (amt.negative) return { dir: 'debit', paise: amt.paise, source: 'sign' };
            return { dir: 'credit', paise: amt.paise, source: 'sign_assumed', flags: ['direction_from_sign_only'] };
        }
    }
    // A zero in both columns (e.g. a memo line) is not a transaction.
    return null;
};

const buildTxn = ({ cols, ref, index, direct, confidenceBase = 0.95, extraFlags = [] }) => {
    const date = parseDate(cols.date);
    const raw = String(cols.description ?? '').replace(/\s+/g, ' ').trim();
    const balance = cols.balance !== undefined ? parseAmount(cols.balance) : null;
    const flags = [...extraFlags, ...(direct.flags || [])];
    let confidence = confidenceBase;
    if (!raw) { flags.push('missing_description'); confidence -= 0.15; }
    if (direct.source === 'sign_assumed') confidence -= 0.25;
    if (direct.dir === null) confidence = 0.2;
    return {
        sourceRow: { ref, index },
        transactionDate: date,
        valueDate: cols.valueDate !== undefined ? parseDate(cols.valueDate) : null,
        rawDescription: raw,
        description: normalizeDescription(raw),
        direction: direct.dir,
        directionSource: direct.source,
        debitPaise: direct.dir === 'debit' ? direct.paise : 0,
        creditPaise: direct.dir === 'credit' ? direct.paise : 0,
        amountPaise: direct.paise,
        balancePaise: balance ? (balance.negative || balance.indicator === 'dr' ? -balance.paise : balance.paise) : null,
        referenceNumber: extractReference(raw, cols.reference),
        paymentMode: paymentMode(raw),
        counterparty: counterparty(raw),
        currency: 'INR',
        confidence: Math.max(0, Math.round(confidence * 100) / 100),
        flags,
    };
};

// ── Strategy 1: header-based ────────────────────────────────────────────────
const extractWithHeader = (rows, header) => {
    const headerRow = rows[header.index];
    const out = [];
    const skipped = [];
    let n = 0;
    for (let i = header.index + 1; i < rows.length; i++) {
        const row = rows[i];
        const cols = assignColumns(row, header, headerRow);
        const date = parseDate(cols.date);
        const text = row.cells.map((c) => String(c.text ?? '')).join(' ');
        // Repeated header on a new page.
        if (!date && roleOf(row.cells[0]?.text ?? '') === 'date') continue;
        if (date) {
            const direct = direction(cols);
            if (!direct) { skipped.push({ ref: row.ref, reason: 'no_amount' }); continue; }
            n += 1;
            out.push(buildTxn({ cols, ref: row.ref, index: n, direct }));
        } else if (out.length && text.trim() && !/opening|closing|total|statement|page \d|brought forward|carried forward/i.test(text)) {
            // A wrapped second line of the previous narration (no date, no amounts).
            const hasAmount = ['debit', 'credit', 'amount', 'balance'].some((r) => cols[r] !== undefined && parseAmount(cols[r]));
            if (!hasAmount && cols.description) {
                const prev = out[out.length - 1];
                prev.rawDescription = `${prev.rawDescription} ${cols.description}`.trim();
                prev.description = normalizeDescription(prev.rawDescription);
                prev.paymentMode = paymentMode(prev.rawDescription);
                prev.counterparty = counterparty(prev.rawDescription);
                prev.referenceNumber = prev.referenceNumber || extractReference(prev.rawDescription, null);
            } else {
                skipped.push({ ref: row.ref, reason: 'not_a_transaction' });
            }
        }
    }
    return { transactions: out, skipped };
};

// ── Strategy 2: fallback for unknown layouts ───────────────────────────────
// Looks at each row for "a date + some money" and guesses. Every record is
// marked low-confidence and "unknown_layout", so the user must review it.
const extractFallback = (rows) => {
    const out = [];
    let n = 0;
    for (const row of rows) {
        const cells = row.cells.map((c) => String(c.text ?? '').trim()).filter(Boolean);
        const dateIdx = cells.findIndex((c) => parseDate(c));
        if (dateIdx === -1) continue;
        const money = cells.map((c, i) => ({ i, a: /[.]\d{1,2}\b|^\d[\d,]*$/.test(c) ? parseAmount(c) : null })).filter((m) => m.a && m.i !== dateIdx);
        if (!money.length) continue;
        const withDec = money.filter((m) => /\./.test(cells[m.i]));
        const pool = withDec.length ? withDec : money;
        const balance = pool.length >= 2 ? pool[pool.length - 1] : null;
        const amt = pool[0];
        const text = cells.filter((_, i) => i !== dateIdx && !pool.some((m) => m.i === i)).join(' ');
        const direct = amt.a.negative || amt.a.indicator === 'dr'
            ? { dir: 'debit', paise: amt.a.paise, source: amt.a.indicator ? 'indicator' : 'sign' }
            : amt.a.indicator === 'cr' ? { dir: 'credit', paise: amt.a.paise, source: 'indicator' }
                : { dir: null, paise: amt.a.paise, source: 'unknown', flags: ['direction_unknown'] };
        n += 1;
        const t = buildTxn({
            cols: { date: cells[dateIdx], description: text, balance: balance ? cells[balance.i] : undefined },
            ref: row.ref, index: n, direct, confidenceBase: 0.5, extraFlags: ['unknown_layout'],
        });
        if (direct.dir === null) { t.amountPaise = amt.a.paise; }
        out.push(t);
    }
    return { transactions: out, skipped: [] };
};

const extractTransactions = (rows) => {
    const text = rows.slice(0, 60).map((r) => r.cells.map((c) => c.text).join(' ')).join('\n');
    const bank = detectBank(text);
    const header = findHeader(rows, bank?.headers || {});
    const result = header ? extractWithHeader(rows, header) : extractFallback(rows);
    return {
        ...result,
        strategy: header ? 'header' : 'fallback',
        metadata: readMetadata(rows, header ? header.index : -1),
    };
};

module.exports = { extractTransactions, roleOf, SYNONYMS };
