const { detectBank } = require('./banks');
const { parseAmount } = require('../money');
const { parseDate } = require('../dates');

// Reads the lines ABOVE the table (bank name, account number, period, opening
// balance). Only a masked account (last 4 digits) is ever kept.
const readMetadata = (rows, headerIndex) => {
    const preamble = rows.slice(0, headerIndex >= 0 ? headerIndex : 40);
    const lines = preamble.map((r) => r.cells.map((c) => String(c.text ?? '')).join(' ').trim()).filter(Boolean);
    const text = lines.join('\n') || rows.slice(0, 40).map((r) => r.cells.map((c) => c.text).join(' ')).join('\n');

    const bank = detectBank(text);
    const acct = /(?:a\/c|account)\s*(?:no\.?|number|#)?\s*[:\-]?\s*([0-9Xx*]{6,20})/i.exec(text);
    const masked = acct ? `XXXX${acct[1].replace(/\D/g, '').slice(-4)}` : null;
    const period = /(?:from|period)[^\d]{0,12}(\d{1,2}[-/. ][A-Za-z0-9]{1,9}[-/. ]\d{2,4})\s*(?:to|-|–)\s*(\d{1,2}[-/. ][A-Za-z0-9]{1,9}[-/. ]\d{2,4})/i.exec(text);
    const opening = /opening\s*balance[^0-9\-(]{0,15}([\d,]+\.?\d*\s*(?:dr|cr)?)/i.exec(text);
    const closing = /closing\s*balance[^0-9\-(]{0,15}([\d,]+\.?\d*\s*(?:dr|cr)?)/i.exec(text);

    return {
        bankName: bank ? bank.name : null,
        maskedAccount: masked,
        periodStart: period ? parseDate(period[1]) : null,
        periodEnd: period ? parseDate(period[2]) : null,
        openingBalancePaise: opening ? parseAmount(opening[1])?.paise ?? null : null,
        closingBalancePaise: closing ? parseAmount(closing[1])?.paise ?? null : null,
    };
};

module.exports = { readMetadata };
