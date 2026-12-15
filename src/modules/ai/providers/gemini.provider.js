const crypto = require('crypto');
const { z } = require('zod');
const logger = require('../../../config/logger');
const metrics = require('../../../config/metrics');
const {
    LLMError, LLMRateLimitError, LLMQuotaExceededError, LLMUnavailableError,
    LLMInvalidOutputError, LLMTimeoutError, LLMDisabledError,
} = require('../llm.interface');
const { withBackoff, createRateGuard, createCooldown } = require('../utils/retry');
const { createTtlCache } = require('../utils/ttlCache');

// Google Gemini provider (official @google/genai SDK).
//
// Free-tier safe by design:
//   * a local rate guard keeps us under the per-minute limit
//   * bounded retries with exponential backoff, only for temporary errors
//   * when the daily quota is gone we stop calling for a cool-down period and
//     tell the caller clearly, so deterministic fallbacks can take over
//   * we never switch model by ourselves and never touch billing
//   * prompts / financial text are NEVER logged — only operation, model, usage

const QUOTA_COOLDOWN_MS = 15 * 60 * 1000;

const toJsonSchema = (schema) => {
    if (schema && typeof schema.safeParse === 'function') {
        const { $schema, ...rest } = z.toJSONSchema(schema); // Gemini does not want the $schema key
        return rest;
    }
    return schema; // already a plain JSON schema
};

const retryDelayMs = (message = '') => {
    const m = /retry(?:Delay)?"?[^0-9]{0,12}(\d+(?:\.\d+)?)\s*s/i.exec(message);
    return m ? Math.round(Number(m[1]) * 1000) : 0;
};

// Turns whatever the SDK threw into one of our error types.
const classifyError = (err) => {
    if (err instanceof LLMError) return err;
    const status = Number(err?.status ?? err?.code) || 0;
    const message = String(err?.message || '');
    const lower = message.toLowerCase();

    if (status === 429 || lower.includes('resource_exhausted')) {
        const delay = retryDelayMs(message);
        const daily = /perday|per day|daily|billing|free_tier_requests.*limit: 0/i.test(message);
        if (daily || delay > 60_000) return new LLMQuotaExceededError(undefined, { cause: err });
        const e = new LLMRateLimitError(undefined, { cause: err });
        e.retryAfterMs = delay;
        return e;
    }
    if (status >= 500 || ['unavailable', 'overloaded', 'econnreset', 'fetch failed', 'etimedout'].some((t) => lower.includes(t))) {
        return new LLMUnavailableError(undefined, { cause: err });
    }
    if (status === 401 || status === 403 || lower.includes('api key')) {
        return new LLMError('The AI service rejected the configured API key.', { code: 'AI_AUTH', cause: err });
    }
    if (status === 404) {
        return new LLMError('The configured AI model is not available for this API key.', { code: 'AI_MODEL_UNAVAILABLE', cause: err });
    }
    return new LLMError('The AI request failed.', { code: 'AI_ERROR', cause: err });
};

const toContents = (messages = []) =>
    messages.map((m) => {
        if (m.role === 'tool') {
            return { role: 'user', parts: [{ functionResponse: { name: m.name, response: m.response } }] };
        }
        if (m.toolCalls?.length) {
            return { role: 'model', parts: m.toolCalls.map((c) => ({ functionCall: { name: c.name, args: c.args } })) };
        }
        return { role: m.role === 'model' ? 'model' : 'user', parts: [{ text: String(m.text ?? '') }] };
    });

const readUsage = (response) => {
    const u = response?.usageMetadata || {};
    return {
        inputTokens: u.promptTokenCount ?? null,
        outputTokens: u.candidatesTokenCount ?? null,
        totalTokens: u.totalTokenCount ?? null,
    };
};

class GeminiProvider {
    constructor({
        apiKey, model, client, timeoutMs = 30_000, maxRetries = 2, rpm = 5, maxInvalidRetries = 1,
        sleep, now,
    } = {}) {
        if (!model) throw new LLMDisabledError('GEMINI_MODEL is not set.');
        if (!client && !apiKey) throw new LLMDisabledError('GEMINI_API_KEY is not set.');
        this.name = 'gemini';
        this.model = model;
        this.timeoutMs = timeoutMs;
        this.maxRetries = maxRetries;
        this.maxInvalidRetries = maxInvalidRetries;
        this.sleep = sleep;
        this.acquire = createRateGuard({ max: rpm, sleep, now });
        this.cooldown = createCooldown({ now });
        this.cache = createTtlCache({ now });
        // Required lazily so tests (which inject `client`) never load the SDK.
        this.client = client || new (require('@google/genai').GoogleGenAI)({ apiKey });
    }

    // One call to the API with guard, timeout, retry, error mapping and metrics.
    async #call(operation, request) {
        if (this.cooldown.active()) {
            metrics.geminiRequests.inc({ operation, outcome: 'quota' });
            throw new LLMQuotaExceededError();
        }
        const started = Date.now();
        try {
            const response = await withBackoff(async () => {
                await this.acquire();
                let timer;
                const timeout = new Promise((_, reject) => {
                    timer = setTimeout(() => reject(new LLMTimeoutError()), this.timeoutMs);
                });
                try {
                    return await Promise.race([
                        this.client.models.generateContent({ model: this.model, ...request }).catch((e) => { throw classifyError(e); }),
                        timeout,
                    ]);
                } finally {
                    clearTimeout(timer);
                }
            }, { maxRetries: this.maxRetries, sleep: this.sleep });

            const usage = readUsage(response);
            if (usage.inputTokens) metrics.geminiTokens.inc({ direction: 'input' }, usage.inputTokens);
            if (usage.outputTokens) metrics.geminiTokens.inc({ direction: 'output' }, usage.outputTokens);
            metrics.geminiRequests.inc({ operation, outcome: 'ok' });
            logger.debug({ operation, model: this.model, usage, ms: Date.now() - started }, 'gemini call ok');
            return { response, usage };
        } catch (err) {
            const e = classifyError(err);
            if (e instanceof LLMQuotaExceededError) {
                this.cooldown.start(QUOTA_COOLDOWN_MS);
                metrics.geminiQuotaErrors.inc();
            }
            const outcome = e instanceof LLMQuotaExceededError ? 'quota' : e instanceof LLMRateLimitError ? 'rate_limited' : 'error';
            metrics.geminiRequests.inc({ operation, outcome });
            logger.warn({ operation, model: this.model, code: e.code }, 'gemini call failed'); // no prompt text, ever
            throw e;
        }
    }

    async generateText({ system, messages, maxOutputTokens = 800, temperature = 0.3 }) {
        const { response, usage } = await this.#call('text', {
            contents: toContents(messages),
            config: { systemInstruction: system, maxOutputTokens, temperature },
        });
        const text = response.text;
        if (!text) throw new LLMInvalidOutputError('The AI returned an empty answer.');
        return { text: text.trim(), usage };
    }

    // Asks for JSON matching a Zod schema and VALIDATES it. A wrong shape is
    // retried a bounded number of times, then reported — never trusted.
    async generateStructured({ system, messages, schema, maxOutputTokens = 1500, temperature = 0, cacheKey }) {
        const key = cacheKey ? crypto.createHash('sha256').update(`${this.model}|${cacheKey}`).digest('hex') : null;
        if (key) {
            const hit = this.cache.get(key);
            if (hit !== undefined) {
                metrics.geminiRequests.inc({ operation: 'structured', outcome: 'cache_hit' });
                return { data: hit, usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 }, cached: true };
            }
        }

        const jsonSchema = toJsonSchema(schema);
        let convo = messages;
        let lastProblem = '';
        for (let attempt = 0; attempt <= this.maxInvalidRetries; attempt++) {
            const { response, usage } = await this.#call('structured', {
                contents: toContents(convo),
                config: {
                    systemInstruction: system, maxOutputTokens, temperature,
                    responseMimeType: 'application/json', responseJsonSchema: jsonSchema,
                },
            });

            let parsed;
            try {
                parsed = JSON.parse(response.text ?? '');
            } catch {
                lastProblem = 'The reply was not valid JSON.';
            }
            if (parsed !== undefined) {
                const check = typeof schema.safeParse === 'function' ? schema.safeParse(parsed) : { success: true, data: parsed };
                if (check.success) {
                    if (key) this.cache.set(key, check.data);
                    return { data: check.data, usage, cached: false };
                }
                lastProblem = `The reply did not match the required format: ${check.error.issues.slice(0, 3).map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`;
            }
            metrics.geminiRequests.inc({ operation: 'structured', outcome: 'invalid_output' });
            convo = [...messages, { role: 'user', text: `Your previous reply was rejected. ${lastProblem} Reply again with ONLY valid JSON in the required format.` }];
        }
        throw new LLMInvalidOutputError(`The AI could not produce a valid structured answer. ${lastProblem}`);
    }

    // The model may ask for tools; WE decide whether and how to run them.
    async generateWithTools({ system, messages, tools, maxOutputTokens = 1200, temperature = 0.2 }) {
        const declarations = tools.map((t) => ({
            name: t.name,
            description: t.description,
            parametersJsonSchema: toJsonSchema(t.inputSchema),
        }));
        const { response, usage } = await this.#call('tools', {
            contents: toContents(messages),
            config: {
                systemInstruction: system, maxOutputTokens, temperature,
                tools: [{ functionDeclarations: declarations }],
                automaticFunctionCalling: { disable: true },
            },
        });
        const calls = (response.functionCalls || []).map((c) => ({ name: c.name, args: c.args || {} }));
        const text = calls.length ? '' : (response.text || '').trim();
        if (!calls.length && !text) throw new LLMInvalidOutputError('The AI returned neither an answer nor a tool request.');
        return { text, toolCalls: calls, usage };
    }

    async listModels() {
        const pager = await this.client.models.list();
        const out = [];
        for await (const m of pager) {
            out.push({ name: String(m.name || '').replace(/^models\//, ''), methods: m.supportedActions || [] });
        }
        return out;
    }
}

module.exports = { GeminiProvider, classifyError, toJsonSchema, toContents };
