const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseAmount, formatPaise } = require('../src/modules/statements/money');
const { parseDate } = require('../src/modules/statements/dates');
const { validateUpload } = require('../src/modules/statements/validation/fileValidator');
const { parseFile } = require('../src/modules/statements/parsers');
const { extractTransactions } = require('../src/modules/statements/extraction/tableExtractor');
const fx = require('./fixtures/statements');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-stmt-'));
const file = (name) => path.join(dir, name);
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const stat = (f) => ({ filePath: f, size: fs.statSync(f).size });

// What every format must extract, exactly.
const expectStandardRows = (res) => {
    const t = res.transactions;
    expect(res.strategy).toBe('header');
    expect(t).toHaveLength(5);
    expect(t.map((x) => x.transactionDate)).toEqual(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05']);
    expect(t.map((x) => x.direction)).toEqual(['debit', 'credit', 'debit', 'debit', 'debit']);
    expect(t.map((x) => x.amountPaise)).toEqual([50000, 3000000, 100000, 200000, 500000]);
    expect(t.map((x) => x.balancePaise)).toEqual([1250000, 4250000, 4150000, 3950000, 3450000]);
    expect(t[0].referenceNumber).toBe('402312345678');
    expect(t[2].paymentMode).toBe('UPI');
    expect(t[1].counterparty).toMatch(/ABC TECHNOLOGIES/);
    expect(res.metadata.bankName).toBe('HDFC Bank');
    expect(res.metadata.maskedAccount).toBe('XXXX6789');
    expect(res.metadata.openingBalancePaise).toBe(1300000);
};

describe('money', () => {
    it('parses amounts exactly, as integer paise', () => {
        expect(parseAmount('1,23,456.78').paise).toBe(12345678);
        expect(parseAmount('₹ 500').paise).toBe(50000);
        expect(parseAmount('0.1').paise + parseAmount('0.2').paise).toBe(30); // no float drift
        expect(parseAmount('(250.50)')).toMatchObject({ paise: 25050, negative: true });
        expect(parseAmount('-99.9')).toMatchObject({ paise: 9990, negative: true });
        expect(parseAmount('1,000.00 Dr')).toMatchObject({ paise: 100000, indicator: 'dr' });
        expect(parseAmount(12.3).paise).toBe(1230);
        expect(formatPaise(123456)).toBe('1234.56');
    });
    it('rejects what is not money', () => {
        for (const bad of ['', '-', 'abc', '12.345', '1.2.3', null, undefined, NaN]) expect(parseAmount(bad)).toBeNull();
    });
});

describe('dates', () => {
    it('reads common bank formats, day-first, and rejects impossible dates', () => {
        expect(parseDate('03/04/2026')).toBe('2026-04-03');
        expect(parseDate('3-Apr-26')).toBe('2026-04-03');
        expect(parseDate('03 Apr 2026')).toBe('2026-04-03');
        expect(parseDate('2026-04-03')).toBe('2026-04-03');
        expect(parseDate('03.04.26')).toBe('2026-04-03');
        expect(parseDate(new Date(Date.UTC(2026, 3, 3)))).toBe('2026-04-03');
        expect(parseDate('31/02/2026')).toBeNull();
        expect(parseDate('hello')).toBeNull();
        expect(parseDate('03/04/2026', { dayFirst: false })).toBe('2026-03-04');
    });
});

describe('file validation', () => {
    it('accepts real files and detects their type from content', async () => {
        fx.writeCsv(file('ok.csv'));
        expect(await validateUpload({ ...stat(file('ok.csv')), originalName: 'ok.csv', mimeType: 'text/csv' })).toEqual({ fileType: 'csv' });
        await fx.writeXlsx(file('ok.xlsx'));
        expect(await validateUpload({ ...stat(file('ok.xlsx')), originalName: 'ok.xlsx' })).toEqual({ fileType: 'xlsx' });
        await fx.writePdf(file('ok.pdf'));
        expect(await validateUpload({ ...stat(file('ok.pdf')), originalName: 'ok.pdf', mimeType: 'application/pdf' })).toEqual({ fileType: 'pdf' });
    });
    it('rejects wrong types, disguised files, empty files and traversal-style names', async () => {
        const v = (name, content, originalName, mimeType) => {
            fs.writeFileSync(file(name), content);
            return validateUpload({ ...stat(file(name)), originalName, mimeType }).catch((e) => e);
        };
        expect((await v('a.exe', 'MZ....', 'evil.exe')).statusCode).toBe(415);
        expect((await v('b.pdf', 'MZ\x90\x00 this is an exe', 'statement.pdf')).statusCode).toBe(400);
        expect((await v('c.csv', 'MZ\x90\x00,exe', 'statement.csv')).statusCode).toBe(400);
        expect((await v('d.csv', 'PK\x03\x04zipdata', 'statement.csv')).statusCode).toBe(400);
        expect((await v('e.xlsx', 'PK\x03\x04notreallyexcel', 'x.xlsx')).statusCode).toBe(400);
        expect((await v('f.csv', '<html><script>', 'x.csv')).statusCode).toBe(400);
        expect((await v('g.csv', 'a,b\n1,2', 'x.csv', 'text/html')).statusCode).toBe(415);
        expect((await v('h.csv', 'a\u0000b', 'x.csv')).statusCode).toBe(400);
        expect((await v('i.pdf', '%PDF-1.4 /JavaScript (app.alert(1))', 'x.pdf')).statusCode).toBe(400);
        expect((await v('j.csv', '', 'x.csv')).statusCode).toBe(400);
        expect((await v('k.csv', 'a,b', '../../etc/passwd')).statusCode).toBe(415);
    });
    it('enforces the size limit', async () => {
        process.env.STATEMENT_MAX_FILE_SIZE_MB = '0.0001';
        try {
            fx.writeCsv(file('big.csv'));
            expect((await validateUpload({ ...stat(file('big.csv')), originalName: 'big.csv' }).catch((e) => e)).statusCode).toBe(413);
        } finally { delete process.env.STATEMENT_MAX_FILE_SIZE_MB; }
    });
});

describe('extraction from each format', () => {
    it('CSV', async () => {
        fx.writeCsv(file('s.csv'));
        expectStandardRows(extractTransactions((await parseFile(file('s.csv'), 'csv')).rows));
    });
    it('XLSX', async () => {
        await fx.writeXlsx(file('s.xlsx'));
        expectStandardRows(extractTransactions((await parseFile(file('s.xlsx'), 'xlsx')).rows));
    });
    it('text PDF (columns found by position, empty cells do not shift anything)', async () => {
        await fx.writePdf(file('s.pdf'));
        const parsed = await parseFile(file('s.pdf'), 'pdf');
        expect(parsed.charCount).toBeGreaterThan(100);
        expectStandardRows(extractTransactions(parsed.rows));
    });
    it('reports no text for an image-only PDF', async () => {
        await fx.writePdf(file('scan.pdf'), { noText: true });
        const parsed = await parseFile(file('scan.pdf'), 'pdf');
        expect(parsed.charCount).toBeLessThan(10);
    });
});

describe('different layouts', () => {
    it('different column order and names (semicolon CSV, Dr/Cr indicator + single amount column)', async () => {
        fs.writeFileSync(file('alt.csv'), [
            'Txn Date;Particulars;Amount;Dr/Cr;Balance',
            '01-Dec-26;COFFEE SHOP;150.00;DR;9,850.00',
            '02-Dec-26;REFUND AMAZON;99.50;CR;9,949.50',
        ].join('\n'));
        const r = extractTransactions((await parseFile(file('alt.csv'), 'csv')).rows);
        expect(r.transactions.map((t) => [t.direction, t.amountPaise, t.directionSource])).toEqual([['debit', 15000, 'indicator'], ['credit', 9950, 'indicator']]);
    });
    it('signed amounts, and no balance column', async () => {
        fs.writeFileSync(file('signed.csv'), ['Date,Description,Amount', '01/12/2026,Rent,"-15,000.00"', '02/12/2026,Interest,12.34'].join('\n'));
        const r = extractTransactions((await parseFile(file('signed.csv'), 'csv')).rows);
        expect(r.transactions[0]).toMatchObject({ direction: 'debit', amountPaise: 1500000, balancePaise: null, directionSource: 'sign' });
        // an unsigned positive with no other evidence is only an assumption -> flagged
        expect(r.transactions[1].flags).toContain('direction_from_sign_only');
    });
    it('multi-line narrations are joined, malformed rows are skipped, not invented', async () => {
        fs.writeFileSync(file('messy.csv'), [
            'Date,Narration,Withdrawal,Deposit,Balance',
            '01/12/2026,UPI-ZOMATO,100.00,,900.00',
            ',CONTINUED ORDER 55,,,',
            'not a date,garbage,5.00,,',
            '02/12/2026,Memo line,,,',
            '03/12/2026,Salary,,500.00,1400.00',
        ].join('\n'));
        const r = extractTransactions((await parseFile(file('messy.csv'), 'csv')).rows);
        expect(r.transactions).toHaveLength(2);
        expect(r.transactions[0].rawDescription).toBe('UPI-ZOMATO CONTINUED ORDER 55');
        expect(r.skipped.map((s) => s.reason)).toContain('no_amount');
    });
    it('unknown layout uses the fallback and marks everything for review', async () => {
        fs.writeFileSync(file('weird.csv'), ['Some Bank', '01/12/2026,Shop A,120.00,880.00', '02/12/2026,Shop B,30.00 Dr,850.00'].join('\n'));
        const r = extractTransactions((await parseFile(file('weird.csv'), 'csv')).rows);
        expect(r.strategy).toBe('fallback');
        expect(r.transactions).toHaveLength(2);
        expect(r.transactions.every((t) => t.flags.includes('unknown_layout') && t.confidence <= 0.5)).toBe(true);
        expect(r.transactions[0].direction).toBeNull(); // not guessed
        expect(r.transactions[1].direction).toBe('debit');
    });
    it('enforces row and page limits', async () => {
        process.env.STATEMENT_MAX_ROWS = '3';
        try {
            fx.writeCsv(file('rows.csv'));
            await expect(parseFile(file('rows.csv'), 'csv')).rejects.toMatchObject({ statusCode: 413 });
        } finally { delete process.env.STATEMENT_MAX_ROWS; }
    });
    it('a corrupt xlsx/pdf fails safely with a friendly error', async () => {
        fs.writeFileSync(file('bad.xlsx'), 'PK\x03\x04 garbage xl/workbook.xml');
        await expect(parseFile(file('bad.xlsx'), 'xlsx')).rejects.toMatchObject({ statusCode: 422 });
        fs.writeFileSync(file('bad.pdf'), '%PDF-1.4 garbage');
        await expect(parseFile(file('bad.pdf'), 'pdf')).rejects.toMatchObject({ statusCode: 422 });
    });
});
