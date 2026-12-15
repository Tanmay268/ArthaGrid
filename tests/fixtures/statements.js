// SYNTHETIC statement fixtures. All names, numbers and amounts are made up for tests.
const fs = require('fs');
const ExcelJS = require('exceljs');

// Opening balance 13,000.00. Balances follow: prev + credit - debit.
const ROWS = [
    ['01/12/2026', 'UPI-SWIGGY-402312345678-FOOD ORDER', '402312345678', '500.00', '', '12,500.00'],
    ['02/12/2026', 'NEFT CR-SALARY ABC TECHNOLOGIES', 'N123456789012', '', '30,000.00', '42,500.00'],
    ['03/12/2026', 'UPI/P2A/123456789012/RAHUL', '123456789012', '1,000.00', '', '41,500.00'],
    ['04/12/2026', 'POS AMAZON SELLER SERVICES', '', '2,000.00', '', '39,500.00'],
    ['05/12/2026', 'ATM WDL MUMBAI', '', '5,000.00', '', '34,500.00'],
];
const HEADER = ['Date', 'Narration', 'Chq./Ref.No.', 'Withdrawal Amt.', 'Deposit Amt.', 'Closing Balance'];
const PREAMBLE = ['HDFC BANK LIMITED', 'Account No : 50100123456789', 'Statement From : 01/12/2026 To : 05/12/2026', 'Opening Balance 13,000.00'];

const csvText = ({ rows = ROWS, header = HEADER, preamble = PREAMBLE } = {}) =>
    [...preamble.map((p) => (p.includes(',') ? `"${p}"` : p)), header.join(','), ...rows.map((r) => r.map((c) => (c.includes(',') ? `"${c}"` : c)).join(','))].join('\n');

const writeCsv = (file, opts) => fs.writeFileSync(file, csvText(opts));

const writeXlsx = async (file, { rows = ROWS, header = HEADER, preamble = PREAMBLE } = {}) => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Statement');
    preamble.forEach((p) => ws.addRow([p]));
    ws.addRow(header);
    rows.forEach((r) => ws.addRow(r));
    await wb.xlsx.writeFile(file);
};

// Text PDF with aligned columns (amount columns right-aligned, like real statements).
// pdfkit's dependencies are ES modules, which Jest cannot load, so the PDF is
// written by a plain Node subprocess (makePdf.js).
const writePdf = async (file, { rows = ROWS, header = HEADER, preamble = PREAMBLE, noText = false } = {}) => {
    const { execFileSync } = require('child_process');
    execFileSync(process.execPath, [require('path').join(__dirname, 'makePdf.js'), file, JSON.stringify({ rows, header, preamble, noText })]);
};

module.exports = { ROWS, HEADER, PREAMBLE, csvText, writeCsv, writeXlsx, writePdf };
