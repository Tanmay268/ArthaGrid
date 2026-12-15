const ExcelJS = require('exceljs');

// Turns an .xlsx cell value into a simple value (text, number or Date).
const plain = (v) => {
    if (v === null || v === undefined) return '';
    if (v instanceof Date) return v;
    if (typeof v === 'object') {
        if ('result' in v) return plain(v.result);            // formula
        if (Array.isArray(v.richText)) return v.richText.map((t) => t.text).join('');
        if ('text' in v) return String(v.text);               // hyperlink
        if ('error' in v) return '';
    }
    return v;
};

const parseExcel = async (filePath, { maxRows }) => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(filePath);

    // Use the sheet with the most rows (statements are usually sheet 1).
    const sheet = [...wb.worksheets].sort((a, b) => b.actualRowCount - a.actualRowCount)[0];
    if (!sheet || sheet.actualRowCount === 0) return { rows: [], pageCount: null };
    if (sheet.actualRowCount > maxRows) {
        const err = new Error(`The sheet has more than ${maxRows} rows. Please upload a shorter period.`);
        err.code = 'TOO_MANY_ROWS';
        throw err;
    }

    const rows = [];
    sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
        const cells = [];
        for (let c = 1; c <= row.cellCount; c++) cells.push({ text: plain(row.getCell(c).value) });
        if (cells.some((c) => c.text !== '')) rows.push({ cells, ref: `row ${rowNumber}` });
    });
    return { rows, pageCount: null };
};

module.exports = { parseExcel };
