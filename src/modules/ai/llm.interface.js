// The contract every LLM provider must follow, plus the error types the rest
// of the app understands. Agents and services talk to THIS, never to a vendor
// SDK, so swapping Gemini for another provider means writing one new file.
//
// A provider is an object with:
//   name, model                       — for logs and the UI
//   generateText({ system, messages, maxOutputTokens, temperature })
//        -> { text, usage }
//   generateStructured({ system, messages, schema, cacheKey? })
//        -> { data, usage }           — `schema` is a Zod schema; `data` is validated
//   generateWithTools({ system, messages, tools })
//        -> { text, toolCalls: [{ name, args }], usage }
//        — it only *asks* for tool calls; the caller runs them (and checks permission)
//   listModels() -> [{ name, methods }]
//
// `messages` = [{ role: 'user' | 'model', text }] or tool results
//            = { role: 'tool', name, response }.
// `usage` = { inputTokens, outputTokens, totalTokens } (any may be null).

// Every failure becomes one of these so callers can pick a deterministic
// fallback without parsing vendor error strings.
class LLMError extends Error {
    constructor(message, { code = 'LLM_ERROR', retryable = false, cause } = {}) {
        super(message);
        this.name = 'LLMError';
        this.code = code;
        this.retryable = retryable;
        if (cause) this.cause = cause;
    }
}

class LLMDisabledError extends LLMError {
    constructor(message = 'The AI assistant is not enabled on this server.') {
        super(message, { code: 'AI_DISABLED' });
    }
}
// Too many requests per minute — worth retrying shortly.
class LLMRateLimitError extends LLMError {
    constructor(message = 'The AI service is busy. Please try again in a moment.', opts = {}) {
        super(message, { code: 'AI_RATE_LIMITED', retryable: true, ...opts });
    }
}
// Free-tier quota used up (usually the daily one). Retrying does not help.
class LLMQuotaExceededError extends LLMError {
    constructor(message = 'The free AI quota has been used up for now. Deterministic features still work.', opts = {}) {
        super(message, { code: 'AI_QUOTA_EXCEEDED', ...opts });
    }
}
class LLMUnavailableError extends LLMError {
    constructor(message = 'The AI service is temporarily unavailable.', opts = {}) {
        super(message, { code: 'AI_UNAVAILABLE', retryable: true, ...opts });
    }
}
// The model answered, but not in the shape we asked for.
class LLMInvalidOutputError extends LLMError {
    constructor(message = 'The AI returned an answer in an unexpected format.', opts = {}) {
        super(message, { code: 'AI_INVALID_OUTPUT', ...opts });
    }
}
class LLMTimeoutError extends LLMError {
    constructor(message = 'The AI service took too long to respond.', opts = {}) {
        super(message, { code: 'AI_TIMEOUT', retryable: true, ...opts });
    }
}

module.exports = {
    LLMError, LLMDisabledError, LLMRateLimitError, LLMQuotaExceededError,
    LLMUnavailableError, LLMInvalidOutputError, LLMTimeoutError,
};
