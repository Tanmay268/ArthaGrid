const request = require('supertest');
const app = require('../src/app');
const db = require('./testUtils/db');
const { createUserWithToken } = require('./testUtils/factories');
const { Transaction } = require('../src/models/Transaction');
const { runWithTenant, LIVE } = require('../src/config/tenant');
const { setProvider, resetProvider } = require('../src/modules/ai/providers/provider.factory');
const { LLMQuotaExceededError } = require('../src/modules/ai/llm.interface');
const { parsePeriod, previousPeriod } = require('../src/modules/agents/periods');
const { classify } = require('../src/modules/agents/intent');
const { sanitizeForLlm, findUnverifiedNumbers } = require('../src/modules/agents/guards');
const { forecast, predictNext } = require('../src/modules/finance/forecast');

beforeAll(async () => db.connect());
afterEach(async () => { await db.clearDatabase(); resetProvider(); delete process.env.GEMINI_API_KEY; delete process.env.GEMINI_MODEL; });
afterAll(async () => db.closeDatabase());

const enableAi = () => { process.env.GEMINI_API_KEY = 'test-key'; process.env.GEMINI_MODEL = 'test-model'; };
const post = (url, token, body) => request(app).post(url).set('Authorization', `Bearer ${token}`).send(body);
const get = (url, token) => request(app).get(url).set('Authorization', `Bearer ${token}`);
const seed = (userId, rows) => runWithTenant(LIVE, () => Transaction.insertMany(rows.map((r) => ({ createdBy: userId, type: 'expense', category: 'food', description: 'x', ...r }))), String(userId));
const march = [10, 12, 11, 13, 12, 10, 11, 900].map((amount, i) => ({ amount, date: new Date(`2025-03-${String(i + 1).padStart(2, '0')}T00:00:00Z`) }));

describe('periods and intent (plain code)', () => {
    const now = new Date('2025-05-15T10:00:00Z');
    test('parses common phrases', () => {
        expect(parsePeriod('last month', now)).toMatchObject({ startDate: '2025-04-01', endDate: '2025-04-30' });
        expect(parsePeriod('this month', now)).toMatchObject({ startDate: '2025-05-01', endDate: '2025-05-31' });
        expect(parsePeriod('in March 2024', now)).toMatchObject({ startDate: '2024-03-01', endDate: '2024-03-31' });
        expect(parsePeriod('in december', now)).toMatchObject({ startDate: '2024-12-01', endDate: '2024-12-31' });
        expect(parsePeriod('2025-02', now)).toMatchObject({ startDate: '2025-02-01', endDate: '2025-02-28' });
        expect(parsePeriod('last 3 months', now)).toMatchObject({ startDate: '2025-03-01', endDate: '2025-05-31' });
        expect(parsePeriod('last quarter', now)).toMatchObject({ startDate: '2025-01-01', endDate: '2025-03-31' });
        expect(parsePeriod('hello', now)).toBeNull();
    });
    test('previous period of a month is the month before', () => {
        expect(previousPeriod({ startDate: '2025-03-01', endDate: '2025-03-31' })).toEqual({ startDate: '2025-02-01', endDate: '2025-02-28' });
        expect(previousPeriod({ startDate: '2025-01-01', endDate: '2025-01-31' })).toEqual({ startDate: '2024-12-01', endDate: '2024-12-31' });
    });
    test('routes questions', () => {
        const r = (q) => classify(q, now).intent;
        expect(r('How much did I spend last month?')).toBe('summary');
        expect(r('Why did my expenses go up in March?')).toBe('compare');
        expect(r('Any unusual spending?')).toBe('anomaly');
        expect(r('forecast my next 3 months')).toBe('forecast');
        expect(r('give me a full report')).toBe('report');
        expect(r('what is the meaning of life')).toBe('general');
    });
});

describe('guards', () => {
    test('model never sees free text', () => {
        const out = sanitizeForLlm({ transactions: [{ amount: 5, description: 'pay to rahul@upi', merchant: 'Rahul', category: 'food' }] });
        expect(JSON.stringify(out)).not.toMatch(/rahul/i);
        expect(out.transactions[0].amount).toBe(5);
    });
    test('finds invented figures, ignores years and small numbers', () => {
        const results = [{ totalExpenses: 979, count: 9 }];
        expect(findUnverifiedNumbers('You spent ₹979 in 2025 across 3 categories (98%).', results)).toEqual([]);
        expect(findUnverifiedNumbers('You spent ₹1,250 last month.', results)).toEqual([1250]);
    });
});

describe('forecasting', () => {
    test('methods behave', () => {
        expect(predictNext('linear_regression', [10, 20, 30])).toBe(40);
        expect(predictNext('moving_average', [10, 20, 30])).toBe(20);
    });
    test('needs at least 3 months', async () => {
        const u = await createUserWithToken({ role: 'analyst' });
        await seed(u.user._id, [{ amount: 100, date: new Date() }]);
        const f = await runWithTenant(LIVE, async () => await forecast({}), String(u.user._id));
        expect(f.available).toBe(false);
    });
    test('forecasts a steady series within its range', async () => {
        const u = await createUserWithToken({ role: 'analyst' });
        const now = new Date('2026-12-15T00:00:00Z');
        await seed(u.user._id, [-6, -5, -4, -3, -2, -1].map((o, i) => ({ amount: 1000 + i * 10, date: new Date(Date.UTC(2026, 11 + o, 10)) })));
        const f = await runWithTenant(LIVE, async () => await forecast({ now, horizonMonths: 2 }), String(u.user._id));
        expect(f.available).toBe(true);
        expect(f.monthsOfHistory).toBe(6);
        expect(f.forecast).toHaveLength(2);
        expect(f.forecast[0].month).toBe('2026-12');
        expect(f.forecast[0].expected).toBeGreaterThan(1000);
        expect(f.forecast[0].low).toBeLessThanOrEqual(f.forecast[0].expected);
        expect(f.forecast[0].high).toBeGreaterThanOrEqual(f.forecast[0].expected);
    });
});

describe('AI analyst API', () => {
    let alice, bob;
    beforeEach(async () => {
        alice = await createUserWithToken({ role: 'analyst' });
        bob = await createUserWithToken({ role: 'viewer' });
        await seed(alice.user._id, [...march, { amount: 50000, type: 'income', category: 'salary', date: new Date('2025-03-01T00:00:00Z') }]);
        await seed(bob.user._id, [{ amount: 7777, date: new Date('2025-03-02T00:00:00Z') }]);
    });

    test('requires login', async () => {
        expect((await request(app).post('/api/v1/ai/chat').send({ message: 'hello' })).status).toBe(401);
    });

    test('works without AI: exact numbers, plain-code answer, saved trace', async () => {
        const res = await post('/api/v1/ai/chat', alice.token, { message: 'How much did I spend in 2025-03?' });
        expect(res.status).toBe(200);
        const d = res.body.data;
        expect(d.mode).toBe('deterministic');
        expect(d.intent).toBe('summary');
        expect(d.answer).toMatch(/₹979/);
        expect(d.warnings.join(' ')).toMatch(/Allow AI/);
        const ex = await get(`/api/v1/ai/executions/${d.executionId}`, alice.token);
        expect(ex.body.data.steps.map((s) => s.type)).toEqual(expect.arrayContaining(['route', 'tool']));
        expect(ex.body.data.steps.find((s) => s.type === 'tool').name).toBe('get_financial_summary');
        expect(JSON.stringify(ex.body.data)).not.toMatch(/How much did I spend/); // prompt is not stored in the trace
    });

    test('no consent means Gemini is never called, even when configured', async () => {
        enableAi();
        const calls = [];
        setProvider({ generateText: async () => { calls.push(1); return { text: 'x', usage: {} }; }, generateWithTools: async () => { calls.push(1); } });
        const res = await post('/api/v1/ai/chat', alice.token, { message: 'summary for 2025-03', aiConsent: false });
        expect(res.body.data.mode).toBe('deterministic');
        expect(calls).toHaveLength(0);
    });

    test('with consent: AI explains, and the model only sees sanitized data', async () => {
        enableAi();
        let seen;
        setProvider({ generateText: async ({ messages }) => { seen = messages[0].text; return { text: 'You have 10 transactions in March 2025, the latest was ₹15 on food.', usage: { inputTokens: 10, outputTokens: 5 } }; } });
        await seed(alice.user._id, [{ amount: 15, description: 'UPI to rahul@okbank secret', merchant: 'Rahul', date: new Date('2025-03-20T00:00:00Z') }]);
        const res = await post('/api/v1/ai/chat', alice.token, { message: 'show recent transactions in 2025-03', aiConsent: true });
        expect(res.body.data.mode).toBe('ai');
        expect(seen).toMatch(/get_transaction_details/);
        expect(seen).not.toMatch(/rahul|secret/i);
        const ex = await get(`/api/v1/ai/executions/${res.body.data.executionId}`, alice.token);
        expect(ex.body.data.llmCalls).toBe(1);
        expect(ex.body.data.tokens.input).toBe(10);
    });

    test('an AI answer with an invented amount is discarded', async () => {
        enableAi();
        setProvider({ generateText: async () => ({ text: 'You spent ₹55,000 in March.', usage: {} }) });
        const res = await post('/api/v1/ai/chat', alice.token, { message: 'how much did I spend in 2025-03', aiConsent: true });
        expect(res.body.data.mode).toBe('deterministic');
        expect(res.body.data.answer).not.toMatch(/55,000/);
        expect(res.body.data.answer).toMatch(/₹979/);
        expect(res.body.data.fallbackReason).toBe('unverified_numbers');
    });

    test('quota exhausted falls back to plain code with a notice', async () => {
        enableAi();
        setProvider({ generateText: async () => { throw new LLMQuotaExceededError('daily quota'); } });
        const res = await post('/api/v1/ai/chat', alice.token, { message: 'how much did I spend in 2025-03', aiConsent: true });
        expect(res.status).toBe(200);
        expect(res.body.data.mode).toBe('deterministic');
        expect(res.body.data.fallbackReason).toBe('quota');
        expect(res.body.data.warnings.join(' ')).toMatch(/quota/);
        expect(res.body.data.answer).toMatch(/₹979/);
    });

    test('unrecognised questions use the model-driven tool loop, bounded to allowed tools', async () => {
        enableAi();
        let step = 0;
        setProvider({
            generateWithTools: async ({ tools, messages }) => {
                expect(tools.map((t) => t.name)).not.toContain('save_analysis');
                step += 1;
                if (step === 1) return { text: '', toolCalls: [{ name: 'get_financial_summary', args: { startDate: '2025-03-01', endDate: '2025-03-31' } }, { name: 'save_analysis', args: { startDate: '2025-03-01', endDate: '2025-03-31' } }], usage: {} };
                expect(JSON.stringify(messages)).toMatch(/not allowed/);
                return { text: 'In March 2025 you spent ₹979.', toolCalls: [], usage: {} };
            },
        });
        const res = await post('/api/v1/ai/chat', alice.token, { message: 'tell me something interesting about my money', aiConsent: true });
        expect(res.body.data.mode).toBe('ai');
        expect(res.body.data.intent).toBe('general');
        expect(res.body.data.pendingApproval).toBeNull(); // the model could not create a draft
    });

    test('a tool-looping model is stopped at the step limit and the answer still arrives', async () => {
        enableAi(); process.env.AGENT_MAX_LLM_STEPS = '2';
        setProvider({ generateWithTools: async () => ({ text: '', toolCalls: [{ name: 'get_financial_summary', args: { startDate: '2025-03-01', endDate: '2025-03-31' } }], usage: {} }) });
        const res = await post('/api/v1/ai/chat', alice.token, { message: 'surprise me', aiConsent: true });
        delete process.env.AGENT_MAX_LLM_STEPS;
        expect(res.status).toBe(200);
        expect(res.body.data.mode).toBe('deterministic');
        expect(res.body.data.answer).toMatch(/₹979/);
    });

    test('viewer cannot use analytics tools through the assistant', async () => {
        const res = await post('/api/v1/ai/chat', bob.token, { message: 'any unusual spending in 2025-03?' });
        expect(res.status).toBe(200);
        expect(res.body.data.answer).toMatch(/could not run/);
        expect(res.body.data.answer).not.toMatch(/7,?777/);
    });

    test('conversations and executions are private', async () => {
        const r = await post('/api/v1/ai/chat', alice.token, { message: 'summary 2025-03' });
        const { conversationId, executionId } = r.body.data;
        expect((await get(`/api/v1/ai/conversations/${conversationId}`, alice.token)).body.data.messages).toHaveLength(2);
        expect((await get(`/api/v1/ai/conversations/${conversationId}`, bob.token)).status).toBe(404);
        expect((await get(`/api/v1/ai/executions/${executionId}`, bob.token)).status).toBe(404);
        expect((await post('/api/v1/ai/chat', bob.token, { message: 'hi there', conversationId })).status).toBe(404);
        expect((await request(app).delete(`/api/v1/ai/conversations/${conversationId}`).set('Authorization', `Bearer ${bob.token}`)).status).toBe(404);
        expect((await get('/api/v1/ai/conversations', bob.token)).body.items).toHaveLength(0);
    });

    test('rejects bad input', async () => {
        expect((await post('/api/v1/ai/chat', alice.token, { message: 'x' })).status).toBe(400);
        expect((await post('/api/v1/ai/chat', alice.token, { message: 'a'.repeat(1001) })).status).toBe(400);
    });

    describe('report approval', () => {
        const propose = async () => (await post('/api/v1/ai/chat', alice.token, { message: 'make a financial report for 2025-03 and save it' })).body.data;

        test('assistant only drafts; user approves; approval cannot be reused', async () => {
            const d = await propose();
            expect(d.pendingApproval.kind).toBe('save_report');
            expect((await get('/api/v1/ai/reports', alice.token)).body.items).toHaveLength(0); // nothing saved yet
            const ok = await post(`/api/v1/ai/approvals/${d.pendingApproval.approvalId}`, alice.token, { decision: 'approve' });
            expect(ok.status).toBe(200);
            expect(ok.body.data.status).toBe('saved');
            const list = await get('/api/v1/ai/reports', alice.token);
            expect(list.body.items).toHaveLength(1);
            const full = await get(`/api/v1/ai/reports/${list.body.items[0]._id}`, alice.token);
            expect(full.body.data.content.overview.totalExpenses).toBe(979);
            expect((await post(`/api/v1/ai/approvals/${d.pendingApproval.approvalId}`, alice.token, { decision: 'approve' })).status).toBe(409);
        });

        test('another user cannot approve or read it', async () => {
            const d = await propose();
            expect((await post(`/api/v1/ai/approvals/${d.pendingApproval.approvalId}`, bob.token, { decision: 'approve' })).status).toBe(404);
            expect((await get(`/api/v1/ai/reports/${d.pendingApproval.reportId}`, bob.token)).status).toBe(404);
        });

        test('a draft changed after review cannot be approved', async () => {
            const d = await propose();
            const { FinancialReport } = require('../src/models/FinancialReport');
            await runWithTenant(LIVE, async () => { await FinancialReport.updateOne({ _id: d.pendingApproval.reportId }, { $set: { 'content.overview.totalExpenses': 1 } }); }, String(alice.user._id));
            expect((await post(`/api/v1/ai/approvals/${d.pendingApproval.approvalId}`, alice.token, { decision: 'approve' })).status).toBe(409);
        });

        test('expired approval is refused; rejecting discards the draft', async () => {
            const d = await propose();
            const { AgentApproval } = require('../src/models/AgentApproval');
            await runWithTenant(LIVE, async () => { await AgentApproval.updateOne({ _id: d.pendingApproval.approvalId }, { $set: { expiresAt: new Date(Date.now() - 1000) } }); }, String(alice.user._id));
            expect((await post(`/api/v1/ai/approvals/${d.pendingApproval.approvalId}`, alice.token, { decision: 'approve' })).status).toBe(410);
            const d2 = await propose();
            expect((await post(`/api/v1/ai/approvals/${d2.pendingApproval.approvalId}`, alice.token, { decision: 'reject' })).body.data.status).toBe('rejected');
            expect((await get(`/api/v1/ai/reports/${d2.pendingApproval.reportId}`, alice.token)).status).toBe(404);
        });
    });

    test('status endpoint reports whether AI is on without leaking the key', async () => {
        enableAi();
        setProvider({ cooldown: { active: () => true } });
        const res = await get('/api/v1/ai/status', alice.token);
        expect(res.body.data).toMatchObject({ aiEnabled: true, quotaCooldown: true });
        expect(JSON.stringify(res.body)).not.toMatch(/test-key/);
    });
});
