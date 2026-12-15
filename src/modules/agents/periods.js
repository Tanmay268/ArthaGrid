// Turns phrases like "last month", "March 2025", "last 3 months" into exact dates.
// Done in plain code so the model never decides what a date range is.

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const iso = (d) => d.toISOString().slice(0, 10);
const utc = (y, m, d) => new Date(Date.UTC(y, m, d));
const monthRange = (y, m) => ({ startDate: iso(utc(y, m, 1)), endDate: iso(utc(y, m + 1, 0)) });
const shiftMonth = (y, m, by) => { const t = y * 12 + m + by; return [Math.floor(t / 12), ((t % 12) + 12) % 12]; };
const label = (r) => `${r.startDate} to ${r.endDate}`;

const parsePeriod = (text, now = new Date()) => {
    const t = String(text || '').toLowerCase();
    const y = now.getUTCFullYear(); const m = now.getUTCMonth();

    let hit = /\b(20\d{2})-(0[1-9]|1[0-2])\b/.exec(t);
    if (hit) return { ...monthRange(Number(hit[1]), Number(hit[2]) - 1), phrase: hit[0] };

    const named = new RegExp(`\\b(${MONTHS.join('|')})\\b(?:\\s+(20\\d{2}))?`).exec(t);
    if (named) {
        const mi = MONTHS.indexOf(named[1]);
        let yy = named[2] ? Number(named[2]) : y;
        if (!named[2] && mi > m) yy -= 1; // "in december" said in March means last December
        return { ...monthRange(yy, mi), phrase: named[0] };
    }

    hit = /\blast\s+(\d{1,2})\s+months?\b/.exec(t);
    if (hit) { const n = Math.min(Number(hit[1]), 24); const [sy, sm] = shiftMonth(y, m, -(n - 1)); return { startDate: iso(utc(sy, sm, 1)), endDate: iso(utc(y, m + 1, 0)), phrase: hit[0] }; }
    hit = /\blast\s+(\d{1,3})\s+days?\b/.exec(t);
    if (hit) { const n = Math.min(Number(hit[1]), 730); return { startDate: iso(new Date(now.getTime() - (n - 1) * 864e5)), endDate: iso(now), phrase: hit[0] }; }

    if (/\blast quarter\b/.test(t)) { const q = Math.floor(m / 3); const [sy, sm] = shiftMonth(y, q * 3, -3); return { startDate: iso(utc(sy, sm, 1)), endDate: iso(utc(sy, sm + 3, 0)), phrase: 'last quarter' }; }
    if (/\bthis quarter\b/.test(t)) { const q = Math.floor(m / 3); return { startDate: iso(utc(y, q * 3, 1)), endDate: iso(utc(y, q * 3 + 3, 0)), phrase: 'this quarter' }; }
    if (/\blast year\b/.test(t)) return { startDate: `${y - 1}-01-01`, endDate: `${y - 1}-12-31`, phrase: 'last year' };
    if (/\b(this year|year to date|ytd)\b/.test(t)) return { startDate: `${y}-01-01`, endDate: iso(now), phrase: 'this year' };
    if (/\blast month\b|\bprevious month\b/.test(t)) { const [ly, lm] = shiftMonth(y, m, -1); return { ...monthRange(ly, lm), phrase: 'last month' }; }
    if (/\bthis month\b/.test(t)) return { ...monthRange(y, m), phrase: 'this month' };
    if (/\blast week\b/.test(t)) return { startDate: iso(new Date(now.getTime() - 6 * 864e5)), endDate: iso(now), phrase: 'last week' };
    return null;
};

// A sensible default when the user did not say: the last 30 days.
const defaultPeriod = (now = new Date()) => ({ startDate: iso(new Date(now.getTime() - 29 * 864e5)), endDate: iso(now), phrase: 'the last 30 days', isDefault: true });

// The period just before `range`, same length in whole months when it is a calendar month, else same number of days.
const previousPeriod = (range) => {
    const s = new Date(`${range.startDate}T00:00:00Z`); const e = new Date(`${range.endDate}T00:00:00Z`);
    const isWholeMonth = s.getUTCDate() === 1 && e.getTime() === utc(e.getUTCFullYear(), e.getUTCMonth() + 1, 0).getTime() && s.getUTCMonth() === e.getUTCMonth();
    if (isWholeMonth) { const [py, pm] = shiftMonth(s.getUTCFullYear(), s.getUTCMonth(), -1); return monthRange(py, pm); }
    const days = Math.round((e - s) / 864e5) + 1;
    return { startDate: iso(new Date(s.getTime() - days * 864e5)), endDate: iso(new Date(s.getTime() - 864e5)) };
};

module.exports = { parsePeriod, defaultPeriod, previousPeriod, label, MONTHS };
