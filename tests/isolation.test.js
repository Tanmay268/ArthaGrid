const request = require('supertest');
const app = require('../src/app');
const db = require('./testUtils/db');
const { createUserWithToken } = require('./testUtils/factories');
const { Transaction } = require('../src/models/Transaction');
const cache = require('../src/utils/cache');
const { runWithTenant, runUnscoped, LIVE } = require('../src/config/tenant');

beforeAll(async () => db.connect());
afterEach(async () => db.clearDatabase());
afterAll(async () => db.closeDatabase());

const get = (url, token) => request(app).get(url).set('Authorization', `Bearer ${token}`);

const twoUsers = async () => {
    const alice = await createUserWithToken({ role: 'admin' });
    const bob = await createUserWithToken({ role: 'admin' });
    await Transaction.create([
        { amount: 1000, type: 'income', category: 'salary', createdBy: alice.user._id, description: 'alice secret salary' },
        { amount: 300, type: 'expense', category: 'food', createdBy: alice.user._id },
    ]);
    await Transaction.create([
        { amount: 50, type: 'expense', category: 'food', createdBy: bob.user._id, description: 'bob lunch' },
    ]);
    return { alice, bob };
};

describe('per-user data isolation', () => {
    it("lists only the caller's own transactions", async () => {
        const { alice, bob } = await twoUsers();
        const a = await get('/api/v1/transactions', alice.token);
        const b = await get('/api/v1/transactions', bob.token);
        expect(a.body.transactions).toHaveLength(2);
        expect(b.body.transactions).toHaveLength(1);
        expect(JSON.stringify(b.body)).not.toContain('alice');
    });

    it("returns 404 (not 403) when fetching, editing or deleting someone else's transaction", async () => {
        const { alice, bob } = await twoUsers();
        const aliceTx = (await get('/api/v1/transactions', alice.token)).body.transactions[0];
        expect((await get(`/api/v1/transactions/${aliceTx._id}`, bob.token)).status).toBe(404);
        const patch = await request(app).patch(`/api/v1/transactions/${aliceTx._id}`)
            .set('Authorization', `Bearer ${bob.token}`).send({ amount: 1 });
        expect(patch.status).toBe(404);
        const del = await request(app).delete(`/api/v1/transactions/${aliceTx._id}`)
            .set('Authorization', `Bearer ${bob.token}`);
        expect(del.status).toBe(404);
        expect(await runUnscoped(() => Transaction.countDocuments({}))).toBe(3);
    });

    it("computes dashboard totals from the caller's data only", async () => {
        const { alice, bob } = await twoUsers();
        const a = await get('/api/v1/dashboard/summary', alice.token);
        const b = await get('/api/v1/dashboard/summary', bob.token);
        expect(a.body.data.totalIncome).toBe(1000);
        expect(a.body.data.totalExpenses).toBe(300);
        expect(b.body.data.totalIncome).toBe(0);
        expect(b.body.data.totalExpenses).toBe(50);
    });

    it("never serves one user's cached response to another user", async () => {
        process.env.ANALYTICS_CACHE_TTL_SECONDS = '30';
        try {
            cache.clear();
            const { alice, bob } = await twoUsers();
            const a1 = await get('/api/v1/dashboard/summary', alice.token);
            const a2 = await get('/api/v1/dashboard/summary', alice.token);
            expect(a2.headers['x-cache']).toBe('HIT');
            const b = await get('/api/v1/dashboard/summary', bob.token);
            expect(b.headers['x-cache']).toBe('MISS');
            expect(b.body.data.totalIncome).toBe(0);
            expect(a1.body.data.totalIncome).toBe(1000);
        } finally {
            delete process.env.ANALYTICS_CACHE_TTL_SECONDS;
        }
    });

    it('keeps budgets private and lets each user have a budget for the same category', async () => {
        const { alice, bob } = await twoUsers();
        const post = (t) => request(app).post('/api/v1/budgets').set('Authorization', `Bearer ${t}`)
            .send({ category: 'food', monthlyLimit: 100 });
        expect((await post(alice.token)).status).toBe(201);
        expect((await post(bob.token)).status).toBe(201);
        expect((await post(bob.token)).status).toBe(409);
        expect((await get('/api/v1/budgets', alice.token)).body.data).toHaveLength(1);
    });

    it('scopes aggregate pipelines, counts and distinct inside runWithTenant', async () => {
        const { alice } = await twoUsers();
        const uid = String(alice.user._id);
        await runWithTenant(LIVE, async () => {
            expect(await Transaction.countDocuments({})).toBe(2);
            expect(await Transaction.distinct('category')).toEqual(expect.arrayContaining(['salary', 'food']));
            const [row] = await Transaction.aggregate([{ $group: { _id: null, n: { $sum: 1 } } }]);
            expect(row.n).toBe(2);
        }, uid);
    });

    it("does not train the category suggester on other users' descriptions", async () => {
        const alice = await createUserWithToken({ role: 'admin' });
        const bob = await createUserWithToken({ role: 'admin' });
        await Transaction.create({ amount: 10, type: 'expense', category: 'healthcare', createdBy: alice.user._id, merchant: 'zorbaxquux', description: 'zorbaxquux zorbaxquux' });
        const ask = (t) => request(app).post('/api/v1/transactions/suggest-category')
            .set('Authorization', `Bearer ${t}`).send({ description: 'zorbaxquux', type: 'expense' });
        expect((await ask(alice.token)).body.data.basedOn.ledgerExamples).toBe(1);
        expect((await ask(bob.token)).body.data.basedOn.ledgerExamples).toBe(0);
    });

    it('keeps admin platform stats platform-wide', async () => {
        const { alice } = await twoUsers();
        const res = await get('/api/v1/admin/stats', alice.token);
        expect(res.status).toBe(200);
        expect(res.body.data.transactions.total).toBe(3);
    });
});
