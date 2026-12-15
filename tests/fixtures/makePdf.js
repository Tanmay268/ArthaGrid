// Writes a synthetic statement PDF. Run by tests/fixtures/statements.js in a plain Node process.
const fs = require('fs');
const PDFDocument = require('pdfkit');

const [file, json] = process.argv.slice(2);
const { rows, header, preamble, noText } = JSON.parse(json);
const doc = new PDFDocument({ size: 'A4', margin: 30 });
doc.pipe(fs.createWriteStream(file));
if (!noText) {
    doc.fontSize(9);
    let y = 40;
    preamble.forEach((p) => { doc.text(p, 30, y); y += 14; });
    y += 10;
    const col = [
        { x: 30, w: 60, a: 'left' }, { x: 95, w: 170, a: 'left' }, { x: 270, w: 70, a: 'left' },
        { x: 345, w: 75, a: 'right' }, { x: 425, w: 75, a: 'right' }, { x: 505, w: 70, a: 'right' },
    ];
    const line = (cells) => { cells.forEach((c, i) => c && doc.text(c, col[i].x, y, { width: col[i].w, align: col[i].a, lineBreak: false })); y += 14; };
    line(header);
    rows.forEach((r) => line(r));
} else {
    doc.rect(40, 40, 300, 200).fill('#cccccc'); // an image-only page: no text at all
}
doc.end();
