const fs = require('fs/promises');

// Text-based PDF -> a grid of rows, each cell remembering where it sat on the
// page (x0/x1). Position matters: in a PDF an EMPTY debit cell simply isn't
// there, so counting cells would shift every column. We assign cells to
// columns by their x position instead (see extraction/tableExtractor.js).
//
// Runs only inside the worker thread (pdfjs-dist is an ES module and is
// CPU-heavy). pdfjs does not run any PDF JavaScript in Node.

let pdfjsPromise;
const loadPdfjs = () => (pdfjsPromise ||= import('pdfjs-dist/legacy/build/pdf.mjs'));

const LINE_TOLERANCE = 2.5; // points: items this close vertically share a line

const parsePdf = async (filePath, { maxPages }) => {
    const pdfjs = await loadPdfjs();
    const data = new Uint8Array(await fs.readFile(filePath));
    const doc = await pdfjs.getDocument({ data, useSystemFonts: true, isEvalSupported: false, disableFontFace: true, verbosity: 0 }).promise;

    if (doc.numPages > maxPages) {
        const err = new Error(`The PDF has ${doc.numPages} pages; the limit is ${maxPages}.`);
        err.code = 'TOO_MANY_PAGES';
        throw err;
    }

    const rows = [];
    let charCount = 0;
    for (let p = 1; p <= doc.numPages; p++) {
        const page = await doc.getPage(p);
        const content = await page.getTextContent();
        const items = content.items
            .filter((it) => typeof it.str === 'string' && it.str.trim() !== '')
            .map((it) => ({
                text: it.str.trim(),
                x0: it.transform[4],
                x1: it.transform[4] + (it.width || 0),
                y: it.transform[5],
                h: it.height || Math.hypot(it.transform[2], it.transform[3]) || 8,
            }));
        charCount += items.reduce((n, it) => n + it.text.replace(/[^A-Za-z0-9]/g, '').length, 0);

        // group into lines (top of page first), then split lines into cells by gaps
        items.sort((a, b) => b.y - a.y || a.x0 - b.x0);
        const lines = [];
        for (const it of items) {
            const last = lines[lines.length - 1];
            if (last && Math.abs(last.y - it.y) <= LINE_TOLERANCE) last.items.push(it);
            else lines.push({ y: it.y, items: [it] });
        }
        lines.forEach((line, i) => {
            line.items.sort((a, b) => a.x0 - b.x0);
            const cells = [];
            for (const it of line.items) {
                const prev = cells[cells.length - 1];
                const gap = prev ? it.x0 - prev.x1 : Infinity;
                if (prev && gap < Math.max(4, 0.6 * it.h)) {
                    prev.text += (gap > 0.5 ? ' ' : '') + it.text; // same cell, next word
                    prev.x1 = it.x1;
                } else {
                    cells.push({ text: it.text, x0: it.x0, x1: it.x1 });
                }
            }
            rows.push({ cells, ref: `page ${p}, line ${i + 1}` });
        });
        page.cleanup();
    }
    const pageCount = doc.numPages;
    await (doc.cleanup?.() ?? null);
    return { rows, pageCount, charCount };
};

module.exports = { parsePdf };
