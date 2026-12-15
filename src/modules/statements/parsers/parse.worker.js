// Runs in a worker thread so heavy parsing never blocks the Express event loop.
const { parentPort, workerData } = require('worker_threads');
const { parseCsv } = require('./csv.parser');
const { parseExcel } = require('./excel.parser');
const { parsePdf } = require('./pdf.parser');

(async () => {
    const { filePath, fileType, limits } = workerData;
    const fn = { csv: parseCsv, xlsx: parseExcel, pdf: parsePdf }[fileType];
    if (!fn) throw Object.assign(new Error('Unsupported file type'), { code: 'UNSUPPORTED' });
    const result = await fn(filePath, limits);
    parentPort.postMessage({ ok: true, result });
})().catch((err) => {
    parentPort.postMessage({ ok: false, error: { message: err.message, code: err.code || 'PARSE_FAILED' } });
});
