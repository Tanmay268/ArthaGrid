const router = require('express').Router();
const rateLimit = require('express-rate-limit');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { shouldSkipRateLimit } = require('../../config/rateLimit');
const authenticate = require('../../middleware/authenticate');
const { currentTenant } = require('../../config/tenant');
const { createArthaGridMcpServer } = require('../../modules/mcp/server');
const logger = require('../../config/logger');

// MCP over Streamable HTTP, STATELESS: every request gets its own server and
// transport, built for the authenticated user and thrown away afterwards. There
// is no session to hijack and nothing shared between users.
const limiter = rateLimit({
    windowMs: 60_000, max: 120, standardHeaders: true, legacyHeaders: false, skip: shouldSkipRateLimit,
    message: { jsonrpc: '2.0', error: { code: -32000, message: 'Too many requests. Please slow down.' }, id: null },
});

const methodNotAllowed = (req, res) => res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed. Use POST.' }, id: null });

router.post('/', limiter, authenticate, async (req, res) => {
    const server = createArthaGridMcpServer({ userId: String(req.user._id), role: req.user.role, tenant: currentTenant() });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => { transport.close(); server.close(); });
    try {
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
    } catch (err) {
        logger.error({ err: err.message }, 'mcp http request failed');
        if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error' }, id: null });
    }
});
router.get('/', methodNotAllowed);
router.delete('/', methodNotAllowed);

module.exports = router;
