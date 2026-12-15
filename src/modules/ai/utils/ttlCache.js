// Tiny in-memory cache with a size cap and expiry. ONLY for non-private
// answers (for example "what category is the merchant 'swiggy'?" after
// redaction). Never put one user's financial answer in here.
const createTtlCache = ({ max = 500, ttlMs = 24 * 60 * 60 * 1000, now = Date.now } = {}) => {
    const map = new Map();
    return {
        get(key) {
            const hit = map.get(key);
            if (!hit) return undefined;
            if (hit.expires < now()) { map.delete(key); return undefined; }
            return hit.value;
        },
        set(key, value) {
            if (map.size >= max) map.delete(map.keys().next().value);
            map.set(key, { value, expires: now() + ttlMs });
        },
        size: () => map.size,
        clear: () => map.clear(),
    };
};
module.exports = { createTtlCache };
