const path = require('path');
const { Worker } = require('worker_threads');
const ApiError = require('../../../utils/ApiError');

const limits = () => ({
    maxRows: Number(process.env.STATEMENT_MAX_ROWS) || 5000,
    maxPages: Number(process.env.STATEMENT_MAX_PAGES) || 50,
});
const timeoutMs = () => (Number(process.env.STATEMENT_PARSE_TIMEOUT_SECONDS) || 60) * 1000;

// Parses a file into a raw grid inside a worker thread, with a memory cap and a
// time limit. A malicious or broken file can crash or hang ITS worker, never the API.
const parseFile = (filePath, fileType) =>
    new Promise((resolve, reject) => {
        const worker = new Worker(path.join(__dirname, 'parse.worker.js'), {
            workerData: { filePath, fileType, limits: limits() },
            resourceLimits: { maxOldGenerationSizeMb: 512 },
        });
        let done = false;
        const finish = (fn, value) => { if (!done) { done = true; clearTimeout(timer); worker.terminate(); fn(value); } };
        const timer = setTimeout(
            () => finish(reject, new ApiError(422, 'Reading this file took too long, so it was stopped.', [{ code: 'PARSE_TIMEOUT' }])),
            timeoutMs()
        );
        worker.once('message', (msg) => {
            if (msg.ok) return finish(resolve, msg.result);
            const tooBig = ['TOO_MANY_ROWS', 'TOO_MANY_PAGES'].includes(msg.error.code);
            finish(reject, new ApiError(tooBig ? 413 : 422, tooBig ? msg.error.message : 'This file could not be read. It may be damaged or in an unsupported layout.', [{ code: msg.error.code }]));
        });
        worker.once('error', () => finish(reject, new ApiError(422, 'This file could not be read. It may be damaged or too complex.', [{ code: 'PARSE_CRASH' }])));
        worker.once('exit', (code) => { if (code !== 0) finish(reject, new ApiError(422, 'This file could not be read.', [{ code: 'PARSE_EXIT' }])); });
    });

module.exports = { parseFile };
