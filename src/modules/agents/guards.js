// Safety checks around what goes to, and comes back from, the language model.

const DROP_KEYS = new Set(['description', 'merchant', 'counterparty', 'fileName', 'rawDescription', 'notice']);

// What the model is allowed to SEE: numbers, categories and dates, never the free
// text of transactions (names, UPI ids, notes). Arrays are capped to keep prompts small.
const sanitizeForLlm = (value, depth = 0) => {
    if (Array.isArray(value)) return value.slice(0, 25).map((v) => sanitizeForLlm(v, depth + 1));
    if (value && typeof value === 'object') {
        const out = {};
        for (const [k, v] of Object.entries(value)) if (!DROP_KEYS.has(k)) out[k] = sanitizeForLlm(v, depth + 1);
        return out;
    }
    return value;
};

const collectNumbers = (value, set = new Set()) => {
    if (typeof value === 'number' && Number.isFinite(value)) set.add(Math.round(value * 100) / 100);
    else if (typeof value === 'string') for (const m of value.matchAll(/\d[\d,]*(?:\.\d+)?/g)) { const n = Number(m[0].replace(/,/g, '')); if (Number.isFinite(n)) set.add(n); }
    else if (Array.isArray(value)) value.forEach((v) => collectNumbers(v, set));
    else if (value && typeof value === 'object') Object.values(value).forEach((v) => collectNumbers(v, set));
    return set;
};

const near = (a, b) => Math.abs(a - b) <= Math.max(1, Math.abs(b) * 0.005);

// Finds amounts in an AI answer that do not appear in the tool results.
// Small numbers (<100, e.g. "3 months", "98%") and years are ignored. Derived
// figures the model computed itself are exactly what we want to catch.
const findUnverifiedNumbers = (answer, results) => {
    const known = [...collectNumbers(results)];
    const bad = [];
    for (const m of String(answer).matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
        const n = Number(m[0].replace(/,/g, ''));
        if (!Number.isFinite(n)) continue;
        const isYear = Number.isInteger(n) && n >= 1900 && n <= 2100;
        if (isYear || (n < 100 && !m[0].includes('.'))) continue;
        if (!known.some((k) => near(n, k))) bad.push(n);
    }
    return [...new Set(bad)];
};

// A question may include names, phone numbers or ids; strip obvious ones before it reaches Gemini.
const { redact } = require('../ai/utils/redact');
const cleanQuestion = (q) => redact(String(q || '')).slice(0, 600);

module.exports = { sanitizeForLlm, findUnverifiedNumbers, collectNumbers, cleanQuestion };
