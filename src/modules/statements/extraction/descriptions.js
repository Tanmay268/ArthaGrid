// Deterministic helpers that read a bank "narration" string. Best effort:
// they give HINTS (reference, payment mode, counterparty). Amounts, dates and
// direction never come from here.

const MODES = [
    ['UPI', /\bupi\b/i], ['NEFT', /\bneft\b/i], ['IMPS', /\bimps\b/i], ['RTGS', /\brtgs\b/i],
    ['ATM', /\batm\b|\bnwd\b|\bcash\s*wdl/i], ['POS', /\bpos\b|\bpurchase\b/i], ['ACH', /\bach\b|\bnach\b|\becs\b/i],
    ['CHEQUE', /\bchq\b|\bcheque\b|\bclg\b/i], ['NET_BANKING', /\binb\b|\bnet\s*banking\b|\bbillpay\b/i],
];

const paymentMode = (text) => (MODES.find(([, re]) => re.test(text)) || [null])[0];

// A 12-digit UPI reference, or a UTR-like code.
const extractReference = (description, refCell) => {
    const cell = String(refCell ?? '').trim();
    // Banks print 0000000000000 or "-" when there is no real reference.
    if (cell && !/^0+$/.test(cell) && !/^[-–—]$/.test(cell) && cell.length >= 6) return cell.replace(/\s+/g, '');
    const text = String(description || '');
    let m = /\bUTR[:\s-]*([A-Z0-9]{10,22})\b/i.exec(text);
    if (m) return m[1].toUpperCase();
    m = /(?<!\d)(\d{12})(?!\d)/.exec(text);
    if (m) return m[1];
    m = /\b([A-Z]{4}[A-Z0-9]?\d{9,16})\b/.exec(text); // e.g. SBIN52024120112345
    return m ? m[1] : null;
};

// Best-effort counterparty: the longest mostly-alphabetic segment between separators.
const counterparty = (text) => {
    const parts = String(text || '').split(/[\/\-@|:*]+/).map((p) => p.trim()).filter(Boolean);
    const candidates = parts.filter((p) => /^[A-Za-z][A-Za-z .&']{2,}$/.test(p) && !/^(upi|neft|imps|rtgs|pos|atm|ach|p2a|p2m|p2p|payment|transfer|to|from|by|dr|cr|ref|bank)$/i.test(p));
    if (!candidates.length) return null;
    return candidates.sort((a, b) => b.length - a.length)[0].replace(/\s+/g, ' ').slice(0, 60);
};

// Readable form for the UI. The ORIGINAL text is always stored separately.
const normalizeDescription = (text) =>
    String(text || '').replace(/\s+/g, ' ').replace(/\s*([\/\-])\s*/g, '$1').trim().slice(0, 500);

// Stable key text for duplicate fingerprints: lowercase letters only, so
// reference numbers / spacing differences between two statements don't matter.
const fingerprintText = (text) => String(text || '').toLowerCase().replace(/[^a-z]+/g, ' ').trim().replace(/\s+/g, ' ');

module.exports = { paymentMode, extractReference, counterparty, normalizeDescription, fingerprintText };
