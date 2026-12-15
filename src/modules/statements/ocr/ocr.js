const ApiError = require('../../../utils/ApiError');

// OCR for scanned (image-only) PDFs. It is deliberately OPTIONAL and LAZY:
//   * normal text PDFs never touch it (OCR is slow and memory-hungry)
//   * the heavy libraries are not required unless you install them:
//         npm install tesseract.js @napi-rs/canvas
//     and set STATEMENT_OCR_ENABLED=true
//   * everything runs locally — no page image ever leaves the server.
//
// STATUS: the text-vs-scan detection is unit tested. The recognition path below
// has NOT been exercised in CI (it needs the optional packages and a
// downloaded language model) — see docs/statements.md "Limitations".

const MIN_TEXT_CHARS = 50; // below this, a PDF is treated as a scan

const looksScanned = (parsed) => (parsed.charCount ?? 0) < MIN_TEXT_CHARS;

const ocrEnabled = () => String(process.env.STATEMENT_OCR_ENABLED).toLowerCase() === 'true';

const optional = (name) => { try { return require(name); } catch { return null; } };

const ocrAvailable = () => ocrEnabled() && Boolean(optional('tesseract.js')) && Boolean(optional('@napi-rs/canvas'));

const notAvailable = () => new ApiError(
    422,
    'This PDF looks like a scanned image, and text recognition (OCR) is not enabled on this server. Please upload a text-based PDF, CSV or Excel statement.',
    [{ code: 'OCR_NOT_AVAILABLE' }]
);

// Renders each page to an image and reads it with Tesseract. Returns the same
// "rows of cells with x positions" shape as the text-PDF parser.
const ocrPdf = async (filePath, { maxPages }) => {
    if (!ocrAvailable()) throw notAvailable();
    const fs = require('fs/promises');
    const { createWorker } = optional('tesseract.js');
    const { createCanvas } = optional('@napi-rs/canvas');
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const doc = await pdfjs.getDocument({ data: new Uint8Array(await fs.readFile(filePath)), verbosity: 0 }).promise;
    if (doc.numPages > maxPages) throw new ApiError(413, `The PDF has ${doc.numPages} pages; the limit is ${maxPages}.`);

    const worker = await createWorker('eng');
    const rows = [];
    try {
        for (let p = 1; p <= doc.numPages; p++) {
            const page = await doc.getPage(p);
            const viewport = page.getViewport({ scale: 2 });
            const canvas = createCanvas(viewport.width, viewport.height);
            await page.render({ canvasContext: canvas.getContext('2d'), viewport, canvas }).promise;
            const { data } = await worker.recognize(canvas.toBuffer('image/png'));
            (data.lines || []).forEach((line, i) => {
                const cells = [];
                for (const w of line.words || []) {
                    const prev = cells[cells.length - 1];
                    const x0 = w.bbox.x0 / 2; const x1 = w.bbox.x1 / 2; // back to PDF points
                    if (prev && x0 - prev.x1 < 8) { prev.text += ` ${w.text}`; prev.x1 = x1; }
                    else cells.push({ text: w.text, x0, x1 });
                }
                if (cells.length) rows.push({ cells, ref: `page ${p}, line ${i + 1} (OCR)` });
            });
        }
    } finally {
        await worker.terminate();
    }
    return { rows, pageCount: doc.numPages, charCount: rows.length };
};

module.exports = { looksScanned, ocrAvailable, ocrPdf, notAvailable, MIN_TEXT_CHARS };
