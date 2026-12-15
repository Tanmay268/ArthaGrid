// Small, exact statistics helpers for the finance engine. Pure functions.
const { mean, stddev, linearRegression } = require('../../utils/stats');

const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const pct = (cur, prev) => (prev > 0 ? round2(((cur - prev) / prev) * 100) : null);

// Linear-interpolation quantile (same as numpy's default). q in [0,1].
const quantile = (values, q) => {
    if (!values.length) return null;
    const s = [...values].sort((a, b) => a - b);
    const pos = (s.length - 1) * q;
    const lo = Math.floor(pos); const hi = Math.ceil(pos);
    return s[lo] + (s[hi] - s[lo]) * (pos - lo);
};

const iqrBounds = (values, k = 1.5) => {
    const q1 = quantile(values, 0.25); const q3 = quantile(values, 0.75);
    if (q1 === null) return null;
    const iqr = q3 - q1;
    return { q1, q3, iqr, lower: q1 - k * iqr, upper: q3 + k * iqr };
};

// 'up' / 'down' / 'flat' from a series, using the regression slope relative to the average level.
const trendDirection = (values, flatBand = 0.02) => {
    if (values.length < 3) return 'insufficient_data';
    const m = mean(values);
    if (m === 0) return 'flat';
    const { slope } = linearRegression(values.map((y, x) => ({ x, y })));
    const rel = slope / Math.abs(m);
    return rel >= flatBand ? 'up' : rel <= -flatBand ? 'down' : 'flat';
};

// Herfindahl index of shares (0..1): 1 = everything in one category.
const concentration = (amounts) => {
    const total = amounts.reduce((s, a) => s + a, 0);
    if (total <= 0) return 0;
    return round2(amounts.reduce((s, a) => s + (a / total) ** 2, 0) * 100) / 100;
};

module.exports = { round2, pct, quantile, iqrBounds, trendDirection, concentration, mean, stddev };
