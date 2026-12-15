const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const ApiError = require('../../../utils/ApiError');

// Where uploaded files wait while they are read. Private to the server
// process (mode 0700), never served over HTTP, and emptied right after reading.
const tempDir = () => {
    const dir = path.resolve(process.env.STATEMENT_TEMP_DIRECTORY || path.join(os.tmpdir(), 'arthagrid-statements'));
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
};

const maxBytes = () => (Number(process.env.STATEMENT_MAX_FILE_SIZE_MB) || 10) * 1024 * 1024;

const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, tempDir()),
    // The client's filename is NEVER used on disk: a random id, no extension.
    filename: (req, file, cb) => cb(null, crypto.randomBytes(24).toString('hex')),
});

const uploader = () => multer({
    storage,
    limits: { fileSize: maxBytes(), files: 1, fields: 5, parts: 8 },
    fileFilter: (req, file, cb) => {
        const ok = /\.(pdf|csv|xlsx)$/i.test(file.originalname || '');
        cb(ok ? null : new ApiError(415, 'Unsupported file type. Please upload a PDF, CSV or XLSX bank statement.'), ok);
    },
}).single('file');

const uploadStatementFile = (req, res, next) => {
    uploader()(req, res, (err) => {
        if (!err) return next();
        if (err.code === 'LIMIT_FILE_SIZE') return next(new ApiError(413, `File is too large. The limit is ${maxBytes() / 1024 / 1024} MB.`));
        if (err instanceof multer.MulterError) return next(ApiError.badRequest('Upload failed: please send exactly one file in the "file" field.'));
        next(err);
    });
};

const removeFile = async (filePath) => {
    if (!filePath) return;
    await fs.promises.unlink(filePath).catch(() => {});
};

// Deletes leftovers (for example from a crash) older than an hour.
const sweepTempDir = async () => {
    const dir = tempDir();
    const now = Date.now();
    for (const name of await fs.promises.readdir(dir)) {
        const p = path.join(dir, name);
        const st = await fs.promises.stat(p).catch(() => null);
        if (st?.isFile() && now - st.mtimeMs > 3600_000) await removeFile(p);
    }
};

// A safe label for the UI: base name only, no control characters, short.
const displayName = (name) => path.basename(String(name || 'statement')).replace(/[^\p{L}\p{N} ._()-]/gu, '_').slice(0, 120);

module.exports = { uploadStatementFile, removeFile, sweepTempDir, tempDir, displayName };
