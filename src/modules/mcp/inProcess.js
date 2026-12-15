const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
const { createArthaGridMcpServer } = require('./server');

// Connects a client to a fresh per-user server inside this process (no network).
// The orchestrator uses this, so agents go through exactly the same tool layer
// (validation, permissions, metrics) as an external MCP client would.
const connectInProcess = async (ctx, clientName = 'arthagrid-orchestrator') => {
    const server = createArthaGridMcpServer(ctx);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: clientName, version: '1.0.0' });
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    return { client, server, close: async () => { await client.close(); await server.close(); } };
};

module.exports = { connectInProcess };
