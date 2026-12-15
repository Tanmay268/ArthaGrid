// Removes personal identifiers from free text BEFORE it can be sent to an
// outside AI service. Deterministic (no AI involved). It is deliberately
// aggressive: a slightly less helpful description is better than leaking an
// account number. Amounts, dates and references are never sent anyway.

const RULES = [
    [/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]'],                 // emails
    [/\b[\w.-]{2,}@[a-z]{2,}\b/gi, '[upi-id]'],                  // UPI ids like rahul@oksbi
    [/(?<!\d)(?:\+?91[\s-]?)?[6-9]\d{9}(?!\d)/g, '[phone]'],     // Indian mobile numbers
    [/\b[A-Z]{5}\d{4}[A-Z]\b/g, '[pan]'],                        // PAN
    [/\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g, '[id-number]'],         // Aadhaar-like 12 digits
    [/\b(?:X|x|\*){2,}\d{2,6}\b/g, '[masked-account]'],          // XXXX1234
    [/\b\d{9,18}\b/g, '[number]'],                               // account / long reference numbers
];

const redact = (text) => {
    let out = String(text ?? '');
    for (const [re, replacement] of RULES) out = out.replace(re, replacement);
    return out.replace(/\s+/g, ' ').trim().slice(0, 200);
};

module.exports = { redact };
