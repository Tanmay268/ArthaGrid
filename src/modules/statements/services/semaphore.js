// Allows at most `limit` jobs at once; the rest wait their turn. Keeps a burst
// of uploads from starting a pile of worker threads on a small free-tier server.
const createSemaphore = (limit) => {
    let active = 0;
    const queue = [];
    const next = () => { if (active < limit && queue.length) { active += 1; queue.shift()(); } };
    return async (fn) => {
        await new Promise((resolve) => { queue.push(resolve); next(); });
        try { return await fn(); } finally { active -= 1; next(); }
    };
};
module.exports = { createSemaphore };
