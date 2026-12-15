const { createUserWithToken } = require('./testUtils/factories');
const { Transaction } = require('../src/models/Transaction');
const { FinancialReport } = require('../src/models/FinancialReport');
const { AgentApproval } = require('../src/models/AgentApproval');
const { runWithTenant, LIVE } = require('../src/config/tenant');
const { connectInProcess } = require('../src/modules/mcp/inProcess');

const call = async (c, name, args) => {
    const r = await c.client.callTool({ name, arguments: args });
    return { isError: r.isError, data: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};

const seed = (userId, rows) => runWithTenant(LIVE, () => Transaction.insertMany(rows.map((r) => ({ createdBy: userId, type: 'expense', category: 'food', description: 'x', ...r }))), String(userId));

const db = require('./testUtils/db');
beforeAll(async () => db.connect());
afterEach(async () => db.clearDatabase());
afterAll(async () => db.closeDatabase());

describe('MCP server', () => {
    let alice, bob, ca, cb;
    beforeEach(async () => {
        alice = await createUserWithToken({ role: 'analyst' });
        bob = await createUserWithToken({ role: 'viewer' });
        const base = [10, 12, 11, 13, 12, 10, 11, 900].map((amount, i) => ({ amount, date: new Date(`2025-03-${String(i + 1).padStart(2, '0')}T00:00:00Z`) }));
        await seed(alice.user._id, [...base, { amount: 50000, type: 'income', category: 'salary', date: new Date('2025-03-01T00:00:00Z') }]);
        await seed(bob.user._id, [{ amount: 7777, date: new Date('2025-03-02T00:00:00Z') }]);
        ca = await connectInProcess({ userId: String(alice.user._id), role: 'analyst', tenant: LIVE });
        cb = await connectInProcess({ userId: String(bob.user._id), role: 'viewer', tenant: LIVE });
    });
    afterEach(async () => { await ca.close(); await cb.close(); });

    test('discovers tools, resources and prompts', async () => {
        const { tools } = await ca.client.listTools();
        expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(['get_financial_summary', 'detect_anomalies', 'save_analysis', 'categorize_transactions']));
        expect(tools).toHaveLength(12);
        expect((await ca.client.listResources()).resources.length).toBeGreaterThanOrEqual(5);
        expect((await ca.client.listResourceTemplates()).resourceTemplates).toHaveLength(2);
        expect((await ca.client.listPrompts()).prompts).toHaveLength(7);
    });

    test('viewer role does not even see analytics tools', async () => {
        const names = (await cb.client.listTools()).tools.map((t) => t.name);
        expect(names).toContain('get_financial_summary');
        expect(names).not.toContain('detect_anomalies');
        const r = await cb.client.callTool({ name: 'detect_anomalies', arguments: { startDate: '2025-03-01', endDate: '2025-03-31' } });
        expect(r.isError).toBe(true);
    });

    test('summary uses only the caller\'s data', async () => {
        const a = await call(ca, 'get_financial_summary', { startDate: '2025-03-01', endDate: '2025-03-31' });
        const b = await call(cb, 'get_financial_summary', { startDate: '2025-03-01', endDate: '2025-03-31' });
        expect(a.data.totalIncome).toBe(50000);
        expect(a.data.totalExpenses).toBe(979);
        expect(b.data.totalExpenses).toBe(7777);
        expect(b.data.totalIncome).toBe(0);
    });

    test('a model-supplied userId is ignored / rejected', async () => {
        const r = await ca.client.callTool({ name: 'get_transaction_details', arguments: { userId: String(bob.user._id), limit: 50 } }).catch((e) => e);
        const data = r.content ? JSON.parse(r.content[0].text) : null;
        if (data) expect(data.transactions.every((t) => t.amount !== 7777)).toBe(true);
    });

    test('invalid input is rejected with a clear error', async () => {
        for (const args of [{ startDate: '2025-13-40', endDate: '2025-03-31' }, { startDate: '2025-04-01', endDate: '2025-03-01' }, { startDate: 'yesterday', endDate: '2025-03-01' }]) {
            const r = await ca.client.callTool({ name: 'get_financial_summary', arguments: args }).catch((e) => ({ isError: true, e }));
            expect(r.isError).toBe(true);
        }
        const r = await ca.client.callTool({ name: 'get_transaction_details', arguments: { limit: 5000 } }).catch((e) => ({ isError: true }));
        expect(r.isError).toBe(true);
    });

    test('detect_anomalies flags the outlier with evidence', async () => {
        const { data } = await call(ca, 'detect_anomalies', { startDate: '2025-03-01', endDate: '2025-03-31' });
        expect(data.anomalies).toHaveLength(1);
        expect(data.anomalies[0].amount).toBe(900);
        expect(data.anomalies[0].methods.length).toBeGreaterThan(0);
        expect(data.caveat).toMatch(/not evidence of fraud/);
    });

    test('anomalies are skipped when history is too short', async () => {
        const carol = await createUserWithToken({ role: 'analyst' });
        await seed(carol.user._id, [{ amount: 5, date: new Date('2025-03-02T00:00:00Z') }, { amount: 500, date: new Date('2025-03-03T00:00:00Z') }]);
        const cc = await connectInProcess({ userId: String(carol.user._id), role: 'analyst', tenant: LIVE });
        const { data } = await call(cc, 'detect_anomalies', { startDate: '2025-03-01', endDate: '2025-03-31', sensitivity: 'high' });
        await cc.close();
        expect(data.categoriesSkipped[0].reason).toBe('insufficient_history');
        expect(data.anomalies).toHaveLength(0);
    });

    test('compare_expenses and ratios are deterministic', async () => {
        const c = await call(ca, 'compare_expenses', { currentPeriodStart: '2025-03-01', currentPeriodEnd: '2025-03-31', previousPeriodStart: '2025-02-01', previousPeriodEnd: '2025-02-28' });
        expect(c.data.current_period || c.data.currentPeriod.total).toBe(979);
        expect(c.data.changePercent).toBeNull();
        const r = await call(ca, 'calculate_financial_ratios', { startDate: '2025-03-01', endDate: '2025-03-31' });
        expect(r.data.savingsRatePercent).toBeCloseTo(98.04, 1);
    });

    test('save_analysis only creates a draft and a bound approval; numbers are server-made', async () => {
        const { data } = await call(ca, 'save_analysis', { startDate: '2025-03-01', endDate: '2025-03-31', reportType: 'monthly' });
        expect(data.status).toBe('awaiting_user_approval');
        const rep = await runWithTenant(LIVE, () => FinancialReport.findById(data.reportId), String(alice.user._id));
        expect(rep.status).toBe('pending_approval');
        expect(rep.content.overview.totalExpenses).toBe(979);
        const ap = await runWithTenant(LIVE, () => AgentApproval.findById(data.approvalId), String(alice.user._id));
        expect(ap.kind).toBe('save_report');
        expect(ap.status).toBe('pending');
        // Bob cannot see Alice's approval
        const seen = await runWithTenant(LIVE, async () => await AgentApproval.findById(data.approvalId), String(bob.user._id));
        expect(seen).toBeNull();
    });

    test('generate_financial_report includes limitations and evidence', async () => {
        const { data } = await call(ca, 'generate_financial_report', { startDate: '2025-03-01', endDate: '2025-03-31' });
        expect(data.dataLimitations.length).toBeGreaterThan(0);
        expect(data.observations.every((o) => o.evidence)).toBe(true);
    });

    test('resources and prompts work; resources are per-user', async () => {
        const res = await ca.client.readResource({ uri: 'finance://transactions/recent' });
        expect(JSON.parse(res.contents[0].text).transactions.length).toBe(9);
        const resB = await cb.client.readResource({ uri: 'finance://transactions/recent' });
        expect(JSON.parse(resB.contents[0].text).transactions.length).toBe(1);
        const p = await ca.client.getPrompt({ name: 'monthly-financial-review', arguments: { month: '2025-03' } });
        expect(p.messages[0].content.text).toMatch(/Never calculate/);
    });

    test('reading someone else\'s statement is refused', async () => {
        const r = await cb.client.callTool({ name: 'analyze_statement_import', arguments: { statementId: '507f1f77bcf86cd799439011' } });
        expect(r.isError).toBe(true);
    });
});

describe('MCP over HTTP', () => {
    const request = require('supertest');
    const app = require('../src/app');
    const rpc = (token, body) => request(app).post('/api/v1/mcp').set('Authorization', `Bearer ${token}`)
        .set('Accept', 'application/json, text/event-stream').send(body);
    const parse = (res) => (res.text.startsWith('event') ? JSON.parse(res.text.split('\n').find((l) => l.startsWith('data:')).slice(5)) : res.body);

    test('requires authentication', async () => {
        const res = await request(app).post('/api/v1/mcp').set('Accept', 'application/json, text/event-stream').send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
        expect(res.status).toBe(401);
    });

    test('lists tools and runs one for the signed-in user', async () => {
        const u = await createUserWithToken({ role: 'analyst' });
        await seed(u.user._id, [{ amount: 42, date: new Date('2025-03-02T00:00:00Z') }]);
        const list = parse(await rpc(u.token, { jsonrpc: '2.0', id: 1, method: 'tools/list' }));
        expect(list.result.tools.length).toBe(12);
        const out = parse(await rpc(u.token, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_financial_summary', arguments: { startDate: '2025-03-01', endDate: '2025-03-31' } } }));
        expect(JSON.parse(out.result.content[0].text).totalExpenses).toBe(42);
    });

    test('GET is not allowed (stateless server)', async () => {
        const u = await createUserWithToken({ role: 'analyst' });
        const res = await request(app).get('/api/v1/mcp').set('Authorization', `Bearer ${u.token}`);
        expect(res.status).toBe(405);
    });
});
