const fs = require('fs/promises');
const { parse } = require('csv-parse/sync');

// CSV -> a plain grid of rows. No bank logic here: that lives in extraction/.
const decode = (buf) => {
    if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
    if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.subarray(3).toString('utf8');
    return buf.toString('utf8');
};

// Pick the separator that appears most consistently in the first lines.
const detectDelimiter = (text) => {
    const lines = text.split(/\r?\n/).filter(Boolean).slice(0, 30);
    let best = ',';
    let bestScore = -1;
    for (const d of [',', ';', '\t', '|']) {
        const counts = lines.map((l) => l.split(d).length - 1).filter((n) => n > 0);
        const score = counts.length * 100 + (counts.length ? Math.min(...counts) : 0);
        if (score > bestScore) { bestScore = score; best = d; }
    }
    return best;
};

const parseCsv = async (filePath, { maxRows }) => {
    const text = decode(await fs.readFile(filePath));
    const records = parse(text, {
        delimiter: detectDelimiter(text),
        relax_column_count: true,
        relax_quotes: true,
        skip_empty_lines: true,
        trim: true,
    });
    if (records.length > maxRows) {
        const err = new Error(`The file has more than ${maxRows} rows. Please upload a shorter period.`);
        err.code = 'TOO_MANY_ROWS';
        throw err;
    }
    return {
        rows: records.map((r, i) => ({ cells: r.map((text) => ({ text: String(text) })), ref: `row ${i + 1}` })),
        pageCount: null,
    };
};

module.exports = { parseCsv };
