const { z } = require('zod');
const { GeminiProvider, classifyError } = require('../src/modules/ai/providers/gemini.provider');
const { aiStatus, createProvider } = require('../src/modules/ai/providers/provider.factory');
const {
    LLMRateLimitError, LLMQuotaExceededError, LLMUnavailableError, LLMInvalidOutputError,
    LLMDisabledError, LLMTimeoutError,
} = require('../src/modules/ai/llm.interface');
const { withBackoff, createRateGuard } = require('../src/modules/ai/utils/retry');
const { redact } = require('../src/modules/ai/utils/redact');

const apiError = (status, message = 'x') => Object.assign(new Error(message), { status });
const reply = (text, extra = {}) => ({ text, usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 }, ...extra });
const fakeClient = (...steps) => {
    const generateContent = jest.fn(async () => {
        const step = steps.shift();
        if (step instanceof Error) throw step;
        return typeof step === 'function' ? step() : step;
    });
    return { models: { generateContent }, generateContent };
};
const make = (client, opts = {}) => new GeminiProvider({ model: 'test-model', client, sleep: async () => {}, rpm: 1000, ...opts });
const user = (text) => [{ role: 'user', text }];

describe('GeminiProvider', () => {
    it('refuses to start without a model or key', () => {
        expect(() => new GeminiProvider({ apiKey: 'k' })).toThrow(LLMDisabledError);
        expect(() => new GeminiProvider({ model: 'm' })).toThrow(LLMDisabledError);
    });

    it('generates text and reports token usage', async () => {
        const c = fakeClient(reply(' hello '));
        const r = await make(c).generateText({ system: 's', messages: user('hi') });
        expect(r.text).toBe('hello');
        expect(r.usage).toEqual({ inputTokens: 10, outputTokens: 5, totalTokens: 15 });
        expect(c.generateContent.mock.calls[0][0].model).toBe('test-model');
    });

    it('returns validated structured data and sends a JSON schema without $schema', async () => {
        const c = fakeClient(reply('{"category":"food"}'));
        const schema = z.object({ category: z.enum(['food', 'fuel']) });
        const r = await make(c).generateStructured({ messages: user('x'), schema });
        expect(r.data).toEqual({ category: 'food' });
        const cfg = c.generateContent.mock.calls[0][0].config;
        expect(cfg.responseMimeType).toBe('application/json');
        expect(cfg.responseJsonSchema.$schema).toBeUndefined();
        expect(cfg.responseJsonSchema.properties.category.enum).toEqual(['food', 'fuel']);
    });

    it('retries once when the shape is wrong, then succeeds', async () => {
        const c = fakeClient(reply('{"category":"spaceships"}'), reply('{"category":"fuel"}'));
        const r = await make(c).generateStructured({ messages: user('x'), schema: z.object({ category: z.enum(['food', 'fuel']) }) });
        expect(r.data.category).toBe('fuel');
        expect(c.generateContent).toHaveBeenCalledTimes(2);
    });

    it('gives up with an invalid-output error rather than trusting bad data', async () => {
        const c = fakeClient(reply('not json'), reply('{"nope":1}'));
        await expect(make(c).generateStructured({ messages: user('x'), schema: z.object({ a: z.string() }) }))
            .rejects.toBeInstanceOf(LLMInvalidOutputError);
        expect(c.generateContent).toHaveBeenCalledTimes(2); // bounded
    });

    it('caches non-private structured answers when a cacheKey is given', async () => {
        const c = fakeClient(reply('{"a":"1"}'));
        const p = make(c);
        const args = { messages: user('x'), schema: z.object({ a: z.string() }), cacheKey: 'merchant:swiggy' };
        await p.generateStructured(args);
        const second = await p.generateStructured(args);
        expect(second.cached).toBe(true);
        expect(c.generateContent).toHaveBeenCalledTimes(1);
    });

    it('returns tool-call requests without running anything', async () => {
        const c = fakeClient({ functionCalls: [{ name: 'get_financial_summary', args: { startDate: '2026-01-01' } }], usageMetadata: {} });
        const r = await make(c).generateWithTools({
            messages: user('totals?'),
            tools: [{ name: 'get_financial_summary', description: 'd', inputSchema: z.object({ startDate: z.string() }) }],
        });
        expect(r.toolCalls).toEqual([{ name: 'get_financial_summary', args: { startDate: '2026-01-01' } }]);
        const cfg = c.generateContent.mock.calls[0][0].config;
        expect(cfg.automaticFunctionCalling).toEqual({ disable: true });
        expect(cfg.tools[0].functionDeclarations[0].parametersJsonSchema.type).toBe('object');
    });

    it('retries a per-minute rate limit, with backoff, then succeeds', async () => {
        const c = fakeClient(apiError(429, 'Resource exhausted. Please retry in 2s'), reply('ok'));
        const r = await make(c).generateText({ messages: user('x') });
        expect(r.text).toBe('ok');
        expect(c.generateContent).toHaveBeenCalledTimes(2);
    });

    it('stops after the retry limit on repeated temporary errors', async () => {
        const c = fakeClient(apiError(503), apiError(503), apiError(503), apiError(503));
        await expect(make(c, { maxRetries: 2 }).generateText({ messages: user('x') })).rejects.toBeInstanceOf(LLMUnavailableError);
        expect(c.generateContent).toHaveBeenCalledTimes(3);
    });

    it('treats a daily quota as final: no retries, then a cool-down with no further calls', async () => {
        const c = fakeClient(apiError(429, 'Quota exceeded for metric ... GenerateRequestsPerDayPerProjectPerModel-FreeTier'));
        const p = make(c);
        await expect(p.generateText({ messages: user('x') })).rejects.toBeInstanceOf(LLMQuotaExceededError);
        await expect(p.generateText({ messages: user('x') })).rejects.toBeInstanceOf(LLMQuotaExceededError);
        expect(c.generateContent).toHaveBeenCalledTimes(1);
    });

    it('times out slow calls', async () => {
        const c = fakeClient(() => new Promise(() => {}));
        await expect(make(c, { timeoutMs: 20, maxRetries: 0 }).generateText({ messages: user('x') })).rejects.toBeInstanceOf(LLMTimeoutError);
    });

    it('does not leak prompt text into error objects it creates', async () => {
        const c = fakeClient(apiError(400, 'bad'));
        const err = await make(c).generateText({ messages: user('MY SECRET ACCOUNT 123456789') }).catch((e) => e);
        expect(err.message).not.toContain('SECRET');
    });
});

describe('error classification', () => {
    it('maps statuses to error types', () => {
        expect(classifyError(apiError(429, 'retry in 5s'))).toBeInstanceOf(LLMRateLimitError);
        expect(classifyError(apiError(429, 'retry in 300s'))).toBeInstanceOf(LLMQuotaExceededError);
        expect(classifyError(apiError(500))).toBeInstanceOf(LLMUnavailableError);
        expect(classifyError(apiError(403)).code).toBe('AI_AUTH');
        expect(classifyError(apiError(404)).code).toBe('AI_MODEL_UNAVAILABLE');
    });
});

describe('retry helpers', () => {
    it('does not retry non-retryable errors', async () => {
        const fn = jest.fn(async () => { throw new LLMQuotaExceededError(); });
        await expect(withBackoff(fn, { sleep: async () => {} })).rejects.toBeInstanceOf(LLMQuotaExceededError);
        expect(fn).toHaveBeenCalledTimes(1);
    });
    it('waits exponentially longer between retries', async () => {
        const waits = [];
        const fn = jest.fn(async () => { throw new LLMUnavailableError(); });
        await expect(withBackoff(fn, { maxRetries: 3, baseMs: 100, random: () => 0, sleep: async (ms) => waits.push(ms) })).rejects.toBeDefined();
        expect(waits).toEqual([100, 200, 400]);
    });
    it('rate guard fails fast instead of waiting forever', async () => {
        let t = 0;
        const guard = createRateGuard({ max: 1, windowMs: 60_000, maxWaitMs: 1000, now: () => t, sleep: async (ms) => { t += ms; } });
        await guard();
        await expect(guard()).rejects.toBeInstanceOf(LLMRateLimitError);
    });
});

describe('factory', () => {
    it('is off without key or model, and never defaults a model', () => {
        expect(aiStatus({}).enabled).toBe(false);
        expect(aiStatus({ GEMINI_API_KEY: 'k' }).reason).toMatch(/GEMINI_MODEL/);
        expect(aiStatus({ AI_ENABLED: 'false', GEMINI_API_KEY: 'k', GEMINI_MODEL: 'm' }).enabled).toBe(false);
        expect(aiStatus({ GEMINI_API_KEY: 'k', GEMINI_MODEL: 'm' }).enabled).toBe(true);
        expect(() => createProvider({})).toThrow(LLMDisabledError);
    });
});

describe('redact', () => {
    it('removes personal identifiers before text can leave the server', () => {
        const out = redact('UPI/P2A/402312345678/rahul.k@oksbi paid 9876543210 ACCT XXXX1234 ABCDE1234F a@b.com');
        expect(out).not.toMatch(/402312345678|rahul|9876543210|XXXX1234|ABCDE1234F|a@b\.com/);
        expect(out).toContain('UPI/P2A');
    });
});
