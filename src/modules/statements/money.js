// Exact money handling for statements.
//
// All amounts inside the import pipeline are INTEGER PAISE (₹12.34 = 1234).
// Parsing is done on the text, never through floating point, so 0.1 + 0.2
// style errors cannot creep into balances or duplicate fingerprints.
// Only at the very last step (saving into the existing ledger, which stores
// rupees as a Number) do we divide by 100.

const CURRENCY = /(?:₹|rs\.?|inr|\$|usd|eur|£|€)/gi;

// Returns { paise, negative, indicator } or null when the cell is blank / not money.
//   indicator: 'dr' | 'cr' | null  (a trailing "Dr"/"Cr" some banks print)
const parseAmount = (raw) => {
    if (raw === null || raw === undefined) return null;
    if (typeof raw === 'number') {
        if (!Number.isFinite(raw)) return null;
        return parseAmount(raw.toFixed(2)); // spreadsheets hand us numbers; fix to 2 dp as TEXT
    }
    let s = String(raw).trim();
    if (!s || /^[-–—.]+$/.test(s)) return null;

    let indicator = null;
    const ind = /\s*\b(dr|cr)\b\.?\s*$/i.exec(s);
    if (ind) { indicator = ind[1].toLowerCase(); s = s.slice(0, ind.index); }

    let negative = false;
    if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1); }
    s = s.replace(CURRENCY, '').replace(/\s+/g, '');
    if (s.startsWith('-') || s.startsWith('−')) { negative = true; s = s.slice(1); }
    else if (s.endsWith('-')) { negative = true; s = s.slice(0, -1); }
    if (s.startsWith('+')) s = s.slice(1);

    s = s.replace(/,/g, ''); // 1,23,456.78 (Indian) and 123,456.78 both
    if (!/^\d+(\.\d+)?$/.test(s) && !/^\.\d+$/.test(s)) return null;

    const [whole = '0', frac = ''] = s.split('.');
    if (frac.length > 2 && /[1-9]/.test(frac.slice(2))) return null; // not a money value (too precise)
    const paise = Number(whole || '0') * 100 + Number((frac + '00').slice(0, 2));
    if (!Number.isSafeInteger(paise)) return null;
    return { paise, negative, indicator };
};

const toRupees = (paise) => paise / 100;
const formatPaise = (paise) => (paise / 100).toFixed(2);

module.exports = { parseAmount, toRupees, formatPaise };
