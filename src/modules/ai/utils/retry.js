const { LLMRateLimitError } = require('../llm.interface');

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Retries `fn` only for errors flagged `retryable`, a bounded number of times,
// waiting longer each time (exponential backoff + a little random jitter so a
// burst of callers does not all retry at the same instant).
const withBackoff = async (fn, { maxRetries = 2, baseMs = 800, maxMs = 8000, sleep = defaultSleep, random = Math.random } = {}) => {
    let attempt = 0;
    for (;;) {
        try {
            return await fn(attempt);
        } catch (err) {
            if (!err.retryable || attempt >= maxRetries) throw err;
            const hinted = Number(err.retryAfterMs) || 0; // the API sometimes says how long to wait
            const wait = Math.min(maxMs, Math.max(hinted, baseMs * 2 ** attempt) + Math.floor(random() * 250));
            await sleep(wait);
            attempt += 1;
        }
    }
};

// Local guard so we do not even SEND more requests than the free tier allows.
// Sliding window: at most `max` calls per `windowMs`. If we would exceed it we
// wait (up to maxWaitMs) and otherwise fail fast with a rate-limit error.
const createRateGuard = ({ max = 5, windowMs = 60_000, maxWaitMs = 10_000, now = Date.now, sleep = defaultSleep } = {}) => {
    const stamps = [];
    return async function acquire() {
        const started = now();
        for (;;) {
            const t = now();
            while (stamps.length && t - stamps[0] >= windowMs) stamps.shift();
            if (stamps.length < max) { stamps.push(t); return; }
            const wait = windowMs - (t - stamps[0]);
            if (t - started + wait > maxWaitMs) {
                throw new LLMRateLimitError('Too many AI requests right now. Please try again in a minute.');
            }
            await sleep(wait);
        }
    };
};

// After a quota-exhausted answer, stop calling for a while instead of
// hammering a door we know is locked.
const createCooldown = ({ now = Date.now } = {}) => {
    let until = 0;
    return {
        start: (ms) => { until = now() + ms; },
        remainingMs: () => Math.max(0, until - now()),
        active: () => now() < until,
        reset: () => { until = 0; },
    };
};

module.exports = { withBackoff, createRateGuard, createCooldown };
