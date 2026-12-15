#!/usr/bin/env node
// Runs the ArthaGrid MCP server over stdio, for desktop MCP clients.
//
//   ARTHAGRID_MCP_TOKEN=<your login JWT> node scripts/mcp-stdio.js
//
// stdout belongs to the MCP protocol, so EVERYTHING else goes to stderr.
// The user is identified by the token; tools never take a user id.
process.env.MCP_STDIO = '1';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'warn';
require('dotenv').config({ quiet: true });
const log = (m) => process.stderr.write(`[arthagrid-mcp] ${m}\n`);
// Anything that would print to stdout (e.g. console.log in dependencies) would corrupt the protocol.
console.log = (...a) => process.stderr.write(`${a.join(' ')}\n`);

(async () => {
    require('../src/config/env');
    const jwt = require('jsonwebtoken');
    const token = process.env.ARTHAGRID_MCP_TOKEN;
    if (!token) { log('Set ARTHAGRID_MCP_TOKEN to your ArthaGrid access token.'); process.exit(1); }

    const connectDB = require('../src/config/db');
    const { LIVE, DEMO, runWithTenant } = require('../src/config/tenant');
    const { User } = require('../src/models/User');
    let decoded;
    try { decoded = jwt.verify(token, process.env.JWT_SECRET); } catch { log('The token is invalid or expired.'); process.exit(1); }
    await connectDB();
    const tenant = decoded.demo ? DEMO : LIVE;
    const user = await runWithTenant(tenant, async () => await User.findById(decoded.id).select('+isActive'));
    if (!user || !user.isActive) { log('User not found or deactivated.'); process.exit(1); }

    const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
    const { createArthaGridMcpServer } = require('../src/modules/mcp/server');
    const server = createArthaGridMcpServer({ userId: String(user._id), role: user.role, tenant });
    await server.connect(new StdioServerTransport());
    log(`ready (role: ${user.role})`);
    const stop = async () => { await server.close(); process.exit(0); };
    process.on('SIGINT', stop); process.on('SIGTERM', stop);
})().catch((e) => { log(`failed to start: ${e.message}`); process.exit(1); });
