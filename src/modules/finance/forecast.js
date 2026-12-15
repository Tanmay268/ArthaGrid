const dashboard = require('../../services/dashboard.service');
const { linearRegression, mean, stddev } = require('../../utils/stats');
const { round2 } = require('./stats');

// Deterministic forecasting. Four simple, explainable methods; the best one is
// chosen by how well it would have predicted each month using only earlier months
// ("backtest"). The AI model never produces a forecast figure.

const METHODS = ['moving_average', 'weighted_moving_average', 'exponential_smoothing', 'linear_regression'];
const MIN_MONTHS = 3;
const BACKTEST_FROM = 3; // need 3 earlier months before we can test a prediction

const predictNext = (method, series) => {
    const n = series.length;
    switch (method) {
        case 'moving_average': return mean(series.slice(-3));
        case 'weighted_moving_average': {
            const w = series.slice(-3); const weights = w.map((_, i) => i + 1);
            return w.reduce((s, v, i) => s + v * weights[i], 0) / weights.reduce((a, b) => a + b, 0);
        }
        case 'exponential_smoothing': {
            const alpha = 0.5; let level = series[0];
            for (let i = 1; i < n; i++) level = alpha * series[i] + (1 - alpha) * level;
            return level;
        }
        case 'linear_regression': {
            const { slope, intercept } = linearRegression(series.map((y, x) => ({ x, y })));
            return slope * n + intercept;
        }
        default: throw new Error(`Unknown method ${method}`);
    }
};

// Mean absolute error of one-step-ahead predictions across the history.
const backtest = (method, series) => {
    const errors = [];
    for (let i = BACKTEST_FROM; i < series.length; i++) errors.push(Math.abs(predictNext(method, series.slice(0, i)) - series[i]));
    return errors.length ? { mae: mean(errors), tested: errors.length } : { mae: null, tested: 0 };
};

// Rolls a method forward by feeding its own predictions back in.
const project = (method, series, horizon) => {
    const s = [...series]; const out = [];
    for (let i = 0; i < horizon; i++) { const v = Math.max(0, predictNext(method, s)); out.push(v); s.push(v); }
    return out;
};

const monthKey = (y, m) => `${y}-${String(m).padStart(2, '0')}`;
const lastCompleteMonths = (count, now = new Date()) => {
    const keys = [];
    let y = now.getUTCFullYear(); let m = now.getUTCMonth(); // m is 0-based; the CURRENT month is excluded
    for (let i = 0; i < count; i++) { if (m === 0) { y -= 1; m = 12; } keys.unshift(monthKey(y, m)); m -= 1; }
    return keys;
};
const nextMonths = (fromKey, count) => {
    let [y, m] = fromKey.split('-').map(Number); const out = [];
    for (let i = 0; i < count; i++) { m += 1; if (m > 12) { m = 1; y += 1; } out.push(monthKey(y, m)); }
    return out;
};

const forecast = async ({ horizonMonths = 3, method = 'auto', metric = 'expenses', historyMonths = 12, now = new Date() } = {}) => {
    const keys = lastCompleteMonths(historyMonths, now);
    const startDate = `${keys[0]}-01`;
    const endDate = new Date(Date.UTC(Number(keys[keys.length - 1].slice(0, 4)), Number(keys[keys.length - 1].slice(5)), 0)).toISOString().slice(0, 10);
    const periods = await dashboard.getTrends({ period: 'monthly', startDate, endDate });
    const byKey = new Map(periods.map((p) => [p.period, p]));
    // Trim leading months before the first month with any data, so a new user isn't "forecast from zeros".
    const firstData = keys.findIndex((k) => byKey.has(k));
    const usedKeys = firstData === -1 ? [] : keys.slice(firstData);
    const series = usedKeys.map((k) => round2(byKey.get(k)?.[metric === 'income' ? 'income' : 'expenses'] || 0));

    const base = { metric, currency: 'INR', history: usedKeys.map((k, i) => ({ month: k, amount: series[i] })), horizonMonths };
    if (series.length < MIN_MONTHS) {
        return { ...base, available: false, reason: `At least ${MIN_MONTHS} complete months of data are needed; you have ${series.length}.`, forecast: [] };
    }

    const scored = METHODS.map((m) => ({ method: m, ...backtest(m, series) }));
    const testable = scored.filter((s) => s.mae !== null);
    let chosen;
    if (method !== 'auto') {
        if (!METHODS.includes(method)) throw new Error('Unknown forecasting method');
        chosen = method;
    } else {
        chosen = testable.length ? testable.sort((a, b) => a.mae - b.mae)[0].method : 'moving_average';
    }
    const chosenScore = scored.find((s) => s.method === chosen);
    const sigma = chosenScore.mae !== null ? chosenScore.mae * 1.25 : stddev(series); // MAE × 1.25 ≈ standard deviation of normal errors
    const values = project(chosen, series, horizonMonths);
    const months = nextMonths(usedKeys[usedKeys.length - 1], horizonMonths);
    const band = 1.28 * sigma; // about an 80% range, assuming errors are roughly normal

    const caveats = [];
    if (series.length < 6) caveats.push('Fewer than 6 months of history: treat this as a rough guide. Methods could not all be tested.');
    if (series.length >= 6 && chosenScore.mae !== null && chosenScore.mae > mean(series) * 0.5) caveats.push('Your spending varies a lot from month to month, so the range is wide.');
    caveats.push('Forecasts assume spending continues roughly as before. One-off events are not predicted.');

    return {
        ...base, available: true, method: chosen, chosenAutomatically: method === 'auto',
        forecast: months.map((month, i) => ({ month, expected: round2(values[i]), low: round2(Math.max(0, values[i] - band)), high: round2(values[i] + band) })),
        rangeNote: 'The range is an approximate 80% interval from how far past predictions were off. It is not a guarantee.',
        methodComparison: scored.map((s) => ({ method: s.method, meanAbsoluteError: s.mae === null ? null : round2(s.mae), monthsTested: s.tested, next: round2(Math.max(0, predictNext(s.method, series))) })),
        monthsOfHistory: series.length, caveats,
    };
};

module.exports = { forecast, predictNext, backtest, METHODS, lastCompleteMonths, nextMonths };
