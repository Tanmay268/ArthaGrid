const client = require('prom-client');

// One private registry (not prom-client's global one) so tests and the app
// can't accidentally double-register the same metric name.
const register = new client.Registry();
client.collectDefaultMetrics({ register }); // CPU, memory, event-loop lag, GC

const BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5];

const httpDuration = new client.Histogram({
    name: 'http_request_duration_seconds',
    help: 'HTTP request latency in seconds',
    labelNames: ['method', 'route', 'status_code'],
    buckets: BUCKETS,
    registers: [register],
});

// Replaces id-looking path segments so /transactions/64b7… and
// /transactions/64c1… land in one time series instead of thousands. This API's
// only path parameter is :id (Mongo ObjectId), plus numeric ids for safety.
const normalizePath = (urlPath) =>
    urlPath
        .split('/')
        .map((seg) => (/^[a-f0-9]{24}$/i.test(seg) || /^\d+$/.test(seg) ? ':id' : seg))
        .join('/');

// Express middleware. Only requests that matched a real route get their path
// as a label; everything else (404s, scanners probing random URLs) collapses
// into a single "unmatched" series, so a bot can't create unbounded label
// values. (req.route is used purely as the "did a route match" signal —
// req.baseUrl/req.params can't be trusted at 'finish' time because Express
// restores them when an error propagates out of a router.)
const metricsMiddleware = (req, res, next) => {
    if (req.path === '/metrics') return next();
    const end = httpDuration.startTimer();
    res.on('finish', () => {
        const route = req.route ? normalizePath(req.originalUrl.split('?')[0]) : 'unmatched';
        end({ method: req.method, route, status_code: res.statusCode });
    });
    next();
};

// Approximates a quantile from cumulative histogram buckets by linear
// interpolation inside the bucket the quantile falls in — the same method
// Prometheus's histogram_quantile() uses. Accurate to bucket resolution, not exact.
const estimateQuantile = (q, bucketCounts, total) => {
    if (total === 0) return 0;
    const target = q * total;
    let prevBound = 0;
    let prevCount = 0;
    for (const { le, count } of bucketCounts) {
        if (count >= target) {
            if (!Number.isFinite(le)) return prevBound;
            const inBucket = count - prevCount;
            const fraction = inBucket === 0 ? 0 : (target - prevCount) / inBucket;
            return prevBound + (le - prevBound) * fraction;
        }
        prevBound = le;
        prevCount = count;
    }
    return prevBound;
};

// Aggregates every label combination into headline numbers for the admin
// dashboard. Counters live in this process's memory: they reset whenever the
// server restarts or a free-tier host spins it down after idling, so these
// are "since last start", not lifetime totals — the API says so explicitly.
const getHttpSummary = async () => {
    const { values } = await httpDuration.get();

    let count = 0;
    let sum = 0;
    let serverErrors = 0;
    let clientErrors = 0;
    const cumulative = new Map(); // le -> total across all labels

    for (const v of values) {
        if (v.metricName.endsWith('_count')) {
            count += v.value;
            const status = Number(v.labels.status_code);
            if (status >= 500) serverErrors += v.value;
            else if (status >= 400) clientErrors += v.value;
        } else if (v.metricName.endsWith('_sum')) {
            sum += v.value;
        } else if (v.metricName.endsWith('_bucket')) {
            const le = v.labels.le === '+Inf' ? Infinity : Number(v.labels.le);
            cumulative.set(le, (cumulative.get(le) || 0) + v.value);
        }
    }

    const buckets = [...cumulative.entries()].sort((a, b) => a[0] - b[0]).map(([le, c]) => ({ le, count: c }));
    const ms = (seconds) => Math.round(seconds * 1000 * 10) / 10;

    return {
        totalRequests: count,
        avgLatencyMs: count ? ms(sum / count) : 0,
        p50Ms: ms(estimateQuantile(0.5, buckets, count)),
        p95Ms: ms(estimateQuantile(0.95, buckets, count)),
        p99Ms: ms(estimateQuantile(0.99, buckets, count)),
        serverErrorRatePercent: count ? Math.round((serverErrors / count) * 10000) / 100 : 0,
        clientErrorRatePercent: count ? Math.round((clientErrors / count) * 10000) / 100 : 0,
    };
};

// ─── AI (Gemini) metrics — labels are small fixed sets, never user data ──────
const geminiRequests = new client.Counter({
    name: 'arthagrid_gemini_requests_total',
    help: 'Gemini API requests by operation and outcome',
    labelNames: ['operation', 'outcome'], // outcome: ok | rate_limited | quota | error | invalid_output | cache_hit
    registers: [register],
});
const geminiQuotaErrors = new client.Counter({
    name: 'arthagrid_gemini_quota_errors_total',
    help: 'Times the Gemini free-tier quota was reported exhausted',
    registers: [register],
});
const geminiTokens = new client.Counter({
    name: 'arthagrid_gemini_tokens_total',
    help: 'Gemini tokens used, by direction',
    labelNames: ['direction'], // input | output
    registers: [register],
});

// ─── Statement import metrics ─────────────────────────────────────────────────
const statementUploads = new client.Counter({
    name: 'arthagrid_statement_uploads_total',
    help: 'Bank statement uploads by file type and outcome',
    labelNames: ['file_type', 'outcome'], // outcome: accepted | rejected
    registers: [register],
});
const statementProcessingDuration = new client.Histogram({
    name: 'arthagrid_statement_processing_duration_seconds',
    help: 'Time to process an uploaded statement up to the review screen',
    labelNames: ['outcome'], // ok | failed
    buckets: [0.1, 0.5, 1, 2, 5, 10, 30, 60],
    registers: [register],
});
const statementImports = new client.Counter({
    name: 'arthagrid_statement_imports_total',
    help: 'Confirmed statement imports by outcome',
    labelNames: ['outcome'], // completed | partially_completed | failed
    registers: [register],
});
const statementDuplicates = new client.Counter({
    name: 'arthagrid_statement_duplicate_transactions_total',
    help: 'Transactions found to be duplicates while processing statements',
    labelNames: ['kind'], // exact | probable | overlap
    registers: [register],
});

// ─── MCP / agent metrics — labels are fixed sets (tool names, outcomes) ───────
const mcpToolCalls = new client.Counter({
    name: 'arthagrid_mcp_tool_calls_total',
    help: 'MCP tool calls by tool and outcome',
    labelNames: ['tool', 'outcome'], // outcome: ok | error | invalid
    registers: [register],
});
const mcpToolDuration = new client.Histogram({
    name: 'arthagrid_mcp_tool_duration_seconds',
    help: 'MCP tool execution time',
    labelNames: ['tool'],
    buckets: [0.01, 0.05, 0.1, 0.5, 1, 2, 5, 10],
    registers: [register],
});

const agentRequests = new client.Counter({
    name: 'arthagrid_agent_requests_total',
    help: 'AI analyst requests by intent, mode and outcome',
    labelNames: ['intent', 'mode', 'outcome'], // mode: ai | deterministic; outcome: ok | failed
    registers: [register],
});
const agentExecutionDuration = new client.Histogram({
    name: 'arthagrid_agent_execution_duration_seconds',
    help: 'End-to-end time of an AI analyst request',
    labelNames: ['mode'],
    buckets: [0.05, 0.25, 0.5, 1, 2, 5, 10, 20, 40],
    registers: [register],
});
const agentErrors = new client.Counter({
    name: 'arthagrid_agent_errors_total',
    help: 'Reasons AI was not used or a request failed',
    labelNames: ['reason'], // quota | rate_limited | unavailable | invalid_output | unverified_numbers | tool_error | disabled | no_consent | internal
    registers: [register],
});

module.exports = {
    agentRequests, agentExecutionDuration, agentErrors,
    mcpToolCalls, mcpToolDuration,
    statementUploads, statementProcessingDuration, statementImports, statementDuplicates,
    geminiRequests, geminiQuotaErrors, geminiTokens, register, metricsMiddleware, getHttpSummary, estimateQuantile };
