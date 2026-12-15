const fs = require('fs/promises');
const path = require('path');
const ApiError = require('../../../utils/ApiError');

// Checks an uploaded file BEFORE any parser touches it. We trust the file's
// real bytes (its "magic number"), not its name or the browser's MIME label —
// both are chosen by the sender.

const TYPE_BY_EXT = { '.pdf': 'pdf', '.csv': 'csv', '.xlsx': 'xlsx' };
const MIME_OK = {
    pdf: ['application/pdf', 'application/octet-stream', 'application/x-pdf'],
    csv: ['text/csv', 'text/plain', 'application/csv', 'application/vnd.ms-excel', 'application/octet-stream'],
    xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/octet-stream'],
};
// Things we never accept, whatever the extension says.
const DANGEROUS_HEADS = [
    [Buffer.from('MZ'), 'Windows executable'],
    [Buffer.from([0x7f, 0x45, 0x4c, 0x46]), 'Linux executable'],
    [Buffer.from('#!'), 'script'],
    [Buffer.from('<?php'), 'script'],
    [Buffer.from('<html', 'utf8'), 'web page'],
    [Buffer.from([0x52, 0x61, 0x72, 0x21]), 'archive'],           // Rar!
    [Buffer.from([0x1f, 0x8b]), 'archive'],                       // gzip
    [Buffer.from('7z\xbc\xaf\x27\x1c', 'latin1'), 'archive'],
];

const limits = () => ({
    maxBytes: (Number(process.env.STATEMENT_MAX_FILE_SIZE_MB) || 10) * 1024 * 1024,
});

const validateUpload = async ({ filePath, originalName, mimeType, size }) => {
    const ext = path.extname(String(originalName || '')).toLowerCase();
    const claimed = TYPE_BY_EXT[ext];
    if (!claimed) throw new ApiError(415, 'Unsupported file type. Please upload a PDF, CSV or XLSX bank statement.');
    if (!size) throw ApiError.badRequest('The uploaded file is empty.');
    if (size > limits().maxBytes) throw new ApiError(413, `File is too large. The limit is ${limits().maxBytes / 1024 / 1024} MB.`);
    if (mimeType && !MIME_OK[claimed].includes(String(mimeType).toLowerCase())) {
        throw new ApiError(415, 'The file type does not match its extension.');
    }

    const handle = await fs.open(filePath, 'r');
    let head;
    try {
        head = Buffer.alloc(Math.min(8192, size));
        await handle.read(head, 0, head.length, 0);
    } finally {
        await handle.close();
    }

    // Allowed signatures first (PK = zip container, which .xlsx is).
    const isPdf = head.subarray(0, 5).toString('latin1') === '%PDF-';
    const isZip = head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;

    if (claimed === 'pdf' && !isPdf) throw ApiError.badRequest('This file is not a valid PDF.');
    if (claimed === 'xlsx') {
        if (!isZip) throw ApiError.badRequest('This file is not a valid Excel (.xlsx) workbook.');
        const whole = await fs.readFile(filePath);
        if (!whole.includes('xl/workbook.xml')) throw ApiError.badRequest('This file is not a valid Excel (.xlsx) workbook.');
        if (whole.includes('vbaProject.bin')) throw ApiError.badRequest('Workbooks with macros are not accepted.');
    }
    if (claimed === 'csv') {
        if (isPdf || isZip) throw ApiError.badRequest('This file is not a CSV file.');
        const utf16 = (head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff);
        if (!utf16 && head.includes(0)) throw ApiError.badRequest('This file does not look like a text CSV file.');
    }
    if (claimed !== 'pdf' && !(claimed === 'xlsx' && isZip)) {
        for (const [sig, label] of DANGEROUS_HEADS) {
            if (head.subarray(0, sig.length).equals(sig)) throw ApiError.badRequest(`This file looks like a ${label}, which is not accepted.`);
        }
    } else if (claimed === 'pdf') {
        // A real PDF starts with %PDF-, but make sure nothing executable hides in the first bytes.
        if (head.includes('/Launch') || head.includes('/JavaScript') || head.includes('/JS ')) {
            throw ApiError.badRequest('PDFs containing scripts or launch actions are not accepted.');
        }
    }
    return { fileType: claimed };
};

module.exports = { validateUpload, limits };
