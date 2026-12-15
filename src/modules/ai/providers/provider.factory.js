const { LLMDisabledError } = require('../llm.interface');

// Picks the LLM provider from environment variables. Adding another vendor
// later = one new case here + one new provider file. Nothing else changes.
//
//   AI_ENABLED     'false' turns every AI feature off (default: on if a key exists)
//   AI_PROVIDER    'gemini' (default)
//   GEMINI_API_KEY secret, never committed
//   GEMINI_MODEL   no default on purpose — free-tier models change often. Run
//                  `npm run ai:check` to see which models your key can use.
//   AI_RPM         requests per minute we allow ourselves (default 5, free-tier safe)
//   AI_MAX_RETRIES retries for temporary errors (default 2)
//   AI_TIMEOUT_SECONDS per-request timeout (default 30)

let instance;

const aiStatus = (env = process.env) => {
    if (String(env.AI_ENABLED).toLowerCase() === 'false') return { enabled: false, reason: 'AI_ENABLED is false' };
    const provider = (env.AI_PROVIDER || 'gemini').toLowerCase();
    if (provider !== 'gemini') return { enabled: false, reason: `Unknown AI_PROVIDER "${provider}"` };
    if (!env.GEMINI_API_KEY) return { enabled: false, reason: 'GEMINI_API_KEY is not set' };
    if (!env.GEMINI_MODEL) return { enabled: false, reason: 'GEMINI_MODEL is not set' };
    return { enabled: true, provider, model: env.GEMINI_MODEL };
};

const createProvider = (env = process.env, overrides = {}) => {
    const status = aiStatus(env);
    if (!status.enabled) throw new LLMDisabledError(`AI is not available: ${status.reason}.`);
    const { GeminiProvider } = require('./gemini.provider');
    return new GeminiProvider({
        apiKey: env.GEMINI_API_KEY,
        model: env.GEMINI_MODEL,
        rpm: Number(env.AI_RPM) || 5,
        maxRetries: env.AI_MAX_RETRIES !== undefined ? Number(env.AI_MAX_RETRIES) : 2,
        timeoutMs: (Number(env.AI_TIMEOUT_SECONDS) || 30) * 1000,
        ...overrides,
    });
};

// Shared instance (so the rate guard and quota cool-down are shared too).
const getProvider = () => {
    if (!instance) instance = createProvider();
    return instance;
};
const resetProvider = () => { instance = undefined; }; // for tests
const setProvider = (p) => { instance = p; };           // for tests

module.exports = { aiStatus, createProvider, getProvider, resetProvider, setProvider };
