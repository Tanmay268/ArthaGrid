// Statement date parsing. Returns a plain 'YYYY-MM-DD' string (no time zone to
// get wrong), or null. Day-first is the default because Indian bank statements
// write 03/04/2026 as 3 April.

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };

const valid = (y, m, d) => {
    if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
};
const iso = (y, m, d) => (valid(y, m, d) ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null);
const fullYear = (yy) => (yy < 100 ? (yy < 70 ? 2000 + yy : 1900 + yy) : yy);

const parseDate = (raw, { dayFirst = true } = {}) => {
    if (raw === null || raw === undefined || raw === '') return null;
    if (raw instanceof Date) {
        return Number.isNaN(raw.getTime()) ? null : iso(raw.getUTCFullYear(), raw.getUTCMonth() + 1, raw.getUTCDate());
    }
    const s = String(raw).trim().replace(/\s+/g, ' ');
    let m;
    if ((m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ].*)?$/.exec(s))) return iso(+m[1], +m[2], +m[3]);
    if ((m = /^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{2,4})(?: .*)?$/.exec(s))) {
        const [a, b] = [+m[1], +m[2]];
        const [d, mo] = dayFirst ? [a, b] : [b, a];
        return iso(fullYear(+m[3]), mo, d);
    }
    if ((m = /^(\d{1,2})[-/. ]([A-Za-z]{3,9})[-/. ,]*(\d{2,4})(?: .*)?$/.exec(s))) {
        const mo = MONTHS[m[2].slice(0, 4).toLowerCase()] || MONTHS[m[2].slice(0, 3).toLowerCase()];
        return mo ? iso(fullYear(+m[3]), mo, +m[1]) : null;
    }
    return null;
};

// Date used when saving into the ledger: noon UTC, so no time zone can move it to another day.
const toLedgerDate = (isoDate) => new Date(`${isoDate}T12:00:00.000Z`);

module.exports = { parseDate, toLedgerDate };
