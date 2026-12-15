// A short, stable name for "who is this transaction with?", used to remember the
// user's own category choices and to detect repeating payments.
const NOISE = new Set(['upi', 'neft', 'imps', 'rtgs', 'pos', 'atm', 'ach', 'nach', 'ecs', 'p2a', 'p2m', 'p2p', 'payment', 'paid', 'transfer', 'to', 'from', 'by', 'dr', 'cr', 'ref', 'bank', 'txn', 'via', 'ltd', 'pvt', 'limited', 'india', 'online', 'purchase', 'debit', 'credit', 'card', 'the', 'and', 'for', 'inb', 'mb', 'billpay', 'bbps', 'sbin', 'hdfc', 'icici', 'axis', 'utr', 'yesb', 'ibl', 'ybl', 'okhdfcbank', 'oksbi', 'okicici', 'okaxis', 'paytm', 'gpay']);

const normalizedMerchant = (row) => {
    const source = row.counterparty || row.description || row.rawDescription || '';
    const words = String(source).toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 3 && !NOISE.has(w));
    const key = words.slice(0, 3).join(' ');
    return key.length >= 3 ? key : null;
};

module.exports = { normalizedMerchant, NOISE };
