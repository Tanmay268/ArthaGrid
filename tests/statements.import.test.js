const fs = require('fs');
const os = require('os');
const path = require('path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-imp-'));
process.env.STATEMENT_TEMP_DIRECTORY = path.join(tmp, 'uploads');

const request = require('supertest');
const app = require('../src/app');
const db = require('./testUtils/db');
const { createUserWithToken } = require('./testUtils/factories');
const { waitForAllJobs } = require('../src/modules/statements/services/statement.service');
const { Transaction } = require('../src/models/Transaction');
const { TransactionCategoryMapping } = require('../src/models/TransactionCategoryMapping');
const { StatementRow } = require('../src/models/StatementRow');
const { AgentApproval } = require('../src/models/AgentApproval');
const { runUnscoped } = require('../src/config/tenant');
const fx = require('./fixtures/statements');

beforeAll(async () => db.connect());
afterEach(async () => { await waitForAllJobs(); await db.clearDatabase(); });
afterAll(async () => { await db.closeDatabase(); fs.rmSync(tmp, { recursive: true, force: true }); });

const auth = (r, t) => r.set('Authorization', `Bearer ${t}`);
const api = {
    upload: async (t, csv = fx.csvText()) => { const id = (await auth(request(app).post('/api/v1/statements/upload'), t).attach('file', Buffer.from(csv), 'a.csv')).body.data.id; await waitForAllJobs(); return id; },
    rows: async (t, id) => (await auth(request(app).get(`/api/v1/statements/${id}/preview`), t)).body.data,
    edit: (t, id, rowId, body) => auth(request(app).patch(`/api/v1/statements/${id}/rows/${rowId}`), t).send(body),
    approve: (t, id) => auth(request(app).post(`/api/v1/statements/${id}/import-approval`), t).send({}),
    confirm: (t, id, approvalId) => auth(request(app).post(`/api/v1/statements/${id}/confirm-import`), t).send({ approvalId }),
    select: (t, id, mode) => auth(request(app).patch(`/api/v1/statements/${id}/selection`), t).send({ mode }),
    get: (t, url) => auth(request(app).get(url), t),
};
const count = (q = {}) => runUnscoped(() => Transaction.countDocuments(q));

describe('review and import', () => {
    it('edits, excludes, confirms and imports exactly the approved transactions; dashboards update', async () => {
        const { user, token } = await createUserWithToken({ role: 'admin' });
        await Transaction.create({ amount: 100, type: 'expense', category: 'food', createdBy: user._id, date: new Date('2026-11-01T12:00:00Z') }); // a manual entry
        const id = await api.upload(token);
        let p = await api.rows(token, id);
        expect(p.summary).toMatchObject({ totalDetected: 5, selected: 5, uncategorized: 1 });
        const byIdx = (i) => p.rows.find((r) => r.index === i)._id;

        expect((await api.edit(token, id, byIdx(3), { category: 'education' })).status).toBe(200);   // user fixes the unknown P2P row
        expect((await api.edit(token, id, byIdx(5), { excluded: true })).status).toBe(200);           // user excludes the ATM row

        const ap = (await api.approve(token, id)).body.data;
        expect(ap.summary).toMatchObject({ willCreate: 4, debitPaise: 350000, creditPaise: 3000000 });
        const done = await api.confirm(token, id, ap.approvalId);
        expect(done.status).toBe(200);
        expect(done.body.data).toMatchObject({ status: 'completed', imported: 4, totalDebitPaise: 350000, totalCreditPaise: 3000000 });

        const txs = await runUnscoped(() => Transaction.find({ source: 'bank_statement' }).sort({ date: 1 }).lean());
        expect(txs.map((t) => [t.amount, t.type, t.category])).toEqual([[500, 'expense', 'food'], [30000, 'income', 'salary'], [1000, 'expense', 'education'], [2000, 'expense', 'shopping']]);
        expect(txs[0]).toMatchObject({ source: 'bank_statement', reviewStatus: 'approved', sourceTransactionReference: '402312345678', accountIdentifier: 'XXXX6789' });
        expect(txs[0].statementImportId).toBeTruthy();
        expect(txs[0].fingerprint).toBeTruthy();

        // manual + imported entries share the same analytics
        const sum = (await api.get(token, '/api/v1/dashboard/summary')).body.data;
        expect(sum.totalIncome).toBe(30000);
        expect(sum.totalExpenses).toBe(100 + 3500);

        // the user's correction was learned, for the next statement
        expect(await runUnscoped(() => TransactionCategoryMapping.countDocuments({ normalizedMerchant: 'rahul', category: 'education' }))).toBe(1);
        const detail = (await api.get(token, `/api/v1/statements/${id}`)).body.data;
        expect(detail).toMatchObject({ processingStatus: 'completed', totalRecordsImported: 4 });
    });

    it('does not let amounts or balances be edited', async () => {
        const { token } = await createUserWithToken({ role: 'viewer' });
        const id = await api.upload(token);
        const row = (await api.rows(token, id)).rows[0];
        const res = await api.edit(token, id, row._id, { description: 'Swiggy dinner', amountPaise: 1, balancePaise: 1 });
        expect(res.status).toBe(200);
        expect(res.body.data).toMatchObject({ description: 'Swiggy dinner', amountPaise: 50000, balancePaise: 1250000 });
        expect((await api.edit(token, id, row._id, { direction: 'credit' })).status).toBe(400); // direction was read from the statement
    });

    it('validates edits', async () => {
        const { token } = await createUserWithToken({ role: 'viewer' });
        const id = await api.upload(token);
        const [r1, r2] = (await api.rows(token, id)).rows;
        expect((await api.edit(token, id, r1._id, { category: 'salary' })).status).toBe(400);     // salary is not an expense category
        expect((await api.edit(token, id, r1._id, { entryType: 'income' })).status).toBe(400);    // a debit cannot be income
        expect((await api.edit(token, id, r2._id, { entryType: 'expense' })).status).toBe(400);   // a credit cannot be expense
        expect((await api.edit(token, id, r1._id, { transactionDate: '2026-02-31' })).status).toBe(400);
        expect((await api.edit(token, id, r1._id, { category: 'nonsense' })).status).toBe(400);
        expect((await api.edit(token, id, r1._id, {})).status).toBe(400);
        expect((await api.edit(token, id, r1._id, { entryType: 'transfer' })).status).toBe(200);
        expect((await api.edit(token, id, r1._id, { entryType: 'transfer', category: 'food' })).status).toBe(200);
    });

    describe('approval is bound to the exact selection', () => {
        it('rejects a modified selection, a reused approval, an expired approval and another user', async () => {
            const alice = await createUserWithToken({ role: 'viewer' });
            const bob = await createUserWithToken({ role: 'viewer' });
            const id = await api.upload(alice.token);
            const rows = (await api.rows(alice.token, id)).rows;

            // modified after approval
            const a1 = (await api.approve(alice.token, id)).body.data;
            await api.edit(alice.token, id, rows[0]._id, { excluded: true });
            expect((await api.confirm(alice.token, id, a1.approvalId)).status).toBe(409);
            expect(await count()).toBe(0);

            // another user can neither see nor use it
            const a2 = (await api.approve(alice.token, id)).body.data;
            expect((await api.confirm(bob.token, id, a2.approvalId)).status).toBe(404);
            expect((await api.approve(bob.token, id)).status).toBe(404);

            // expired
            await runUnscoped(() => AgentApproval.updateOne({ _id: a2.approvalId }, { $set: { expiresAt: new Date(Date.now() - 1000) } }));
            expect((await api.confirm(alice.token, id, a2.approvalId)).status).toBe(410);

            // a made-up approval id
            expect((await api.confirm(alice.token, id, '0123456789abcdef01234567')).status).toBe(404);

            // reused
            const a3 = (await api.approve(alice.token, id)).body.data;
            expect((await api.confirm(alice.token, id, a3.approvalId)).status).toBe(200);
            expect((await api.confirm(alice.token, id, a3.approvalId)).status).toBe(409);
            expect(await count()).toBe(4);
        });

        it('two simultaneous confirmations import once', async () => {
            const { token } = await createUserWithToken({ role: 'viewer' });
            const id = await api.upload(token);
            const a = (await api.approve(token, id)).body.data;
            const [x, y] = await Promise.all([api.confirm(token, id, a.approvalId), api.confirm(token, id, a.approvalId)]);
            expect([x.status, y.status].sort()).toEqual([200, 409]);
            expect(await count()).toBe(5);
        });

        it('refuses to import when nothing is selected', async () => {
            const { token } = await createUserWithToken({ role: 'viewer' });
            const id = await api.upload(token);
            await api.select(token, id, 'none');
            expect((await api.approve(token, id)).status).toBe(400);
        });
    });

    describe('idempotent import and duplicates', () => {
        it('uploading and importing the same statement twice never duplicates, and the second copy is held back as an exact duplicate', async () => {
            const { token } = await createUserWithToken({ role: 'viewer' });
            const id1 = await api.upload(token);
            await api.confirm(token, id1, (await api.approve(token, id1)).body.data.approvalId);
            expect(await count()).toBe(5);

            const id2 = await api.upload(token);
            const p = await api.rows(token, id2);
            expect(p.rows.every((r) => r.duplicateStatus === 'exact' && r.selected === false)).toBe(true);
            expect(p.summary.selected).toBe(0);
            expect((await api.approve(token, id2)).status).toBe(400);

            // even if the user force-selects every duplicate row, the ledger refuses a second copy
            await runUnscoped(() => StatementRow.updateMany({ importId: id2 }, { $set: { selected: true } }));
            const a = (await api.approve(token, id2)).body.data;
            const res = await api.confirm(token, id2, a.approvalId);
            expect(res.body.data.imported).toBe(0);
            expect(res.body.data.skipped.every((s) => s.reason === 'already_in_ledger')).toBe(true);
            expect(await count()).toBe(5);
        });

        it('an overlapping statement imports only its new transactions', async () => {
            const { token } = await createUserWithToken({ role: 'viewer' });
            const id1 = await api.upload(token, fx.csvText({ rows: fx.ROWS.slice(0, 3) }));
            await api.confirm(token, id1, (await api.approve(token, id1)).body.data.approvalId);
            expect(await count()).toBe(3);

            const id2 = await api.upload(token, fx.csvText({ rows: fx.ROWS.slice(1) })); // rows 2..5
            const p = await api.rows(token, id2);
            expect(p.rows.map((r) => r.duplicateStatus)).toEqual(['overlap', 'overlap', 'new', 'new']);
            expect(p.summary).toMatchObject({ potentialDuplicates: 2, validNew: 2, selected: 2 });
            const done = await api.confirm(token, id2, (await api.approve(token, id2)).body.data.approvalId);
            expect(done.body.data.imported).toBe(2);
            expect(await count()).toBe(5);
        });

        it('two identical payments on the same day are both imported', async () => {
            const { token } = await createUserWithToken({ role: 'viewer' });
            const rows = [['01/12/2026', 'UPI-SWIGGY-FOOD', '', '100.00', '', '900.00'], ['01/12/2026', 'UPI-SWIGGY-FOOD', '', '100.00', '', '800.00']];
            const id = await api.upload(token, fx.csvText({ rows }));
            const done = await api.confirm(token, id, (await api.approve(token, id)).body.data.approvalId);
            expect(done.body.data.imported).toBe(2);
        });
    });

    it('imports transfers and refunds so that analytics stay correct', async () => {
        const { token } = await createUserWithToken({ role: 'admin' });
        const rows = [
            ['01/12/2026', 'AMAZON SELLER', '', '1,000.00', '', '9,000.00'],
            ['02/12/2026', 'REFUND AMAZON SELLER', '', '', '300.00', '9,300.00'],
            ['03/12/2026', 'TRF TO SELF SB 998877', '', '5,000.00', '', '4,300.00'],
            ['04/12/2026', 'NEFT SALARY ACME', '', '', '20,000.00', '24,300.00'],
        ];
        const id = await api.upload(token, fx.csvText({ rows, preamble: ['Opening Balance 10,000.00'] }));
        const p = await api.rows(token, id);
        expect(p.rows.map((r) => r.entryType)).toEqual(['expense', 'refund', 'transfer', 'income']);
        const done = await api.confirm(token, id, (await api.approve(token, id)).body.data.approvalId);
        expect(done.body.data.imported).toBe(4);
        const sum = (await api.get(token, '/api/v1/dashboard/summary')).body.data;
        expect(sum.totalIncome).toBe(20000);       // not 20,300 (refund) and not +5,000 (transfer)
        expect(sum.totalExpenses).toBe(700);       // 1,000 - 300 refund; the 5,000 transfer is not an expense
        expect((await api.get(token, '/api/v1/transactions')).body.pagination.total).toBe(4); // but all 4 are visible
    });

    it("lets a user supply the direction of a row that could not be read, then imports it", async () => {
        const { token } = await createUserWithToken({ role: 'viewer' });
        const id = await api.upload(token, ['Some Bank', '01/12/2026,Shop A,120.00', '02/12/2026,Shop B,30.00'].join('\n'));
        const p = await api.rows(token, id);
        expect(p.summary.selected).toBe(0);
        expect((await api.edit(token, id, p.rows[0]._id, { direction: 'debit', selected: true })).status).toBe(200);
        const done = await api.confirm(token, id, (await api.approve(token, id)).body.data.approvalId);
        expect(done.body.data.imported).toBe(1);
        const t = await runUnscoped(() => Transaction.findOne({ source: 'bank_statement' }).lean());
        expect(t).toMatchObject({ amount: 120, type: 'expense', category: 'other_expense', reviewStatus: 'needs_review' });
    });

    it('cannot edit or import a finished statement again', async () => {
        const { token } = await createUserWithToken({ role: 'viewer' });
        const id = await api.upload(token);
        await api.confirm(token, id, (await api.approve(token, id)).body.data.approvalId);
        const row = (await api.rows(token, id)).rows[0];
        expect((await api.edit(token, id, row._id, { description: 'x' })).status).toBe(409);
        expect((await api.approve(token, id)).status).toBe(409);
    });

    it("deleting a statement keeps the transactions already imported", async () => {
        const { token } = await createUserWithToken({ role: 'viewer' });
        const id = await api.upload(token);
        await api.confirm(token, id, (await api.approve(token, id)).body.data.approvalId);
        expect((await auth(request(app).delete(`/api/v1/statements/${id}`), token)).status).toBe(200);
        expect(await count()).toBe(5);
    });

    it('select-all-valid skips held-back duplicates, and rows of another user are unreachable', async () => {
        const alice = await createUserWithToken({ role: 'viewer' });
        const bob = await createUserWithToken({ role: 'viewer' });
        const id = await api.upload(alice.token);
        const row = (await api.rows(alice.token, id)).rows[0];
        expect((await api.edit(bob.token, id, row._id, { description: 'hack' })).status).toBe(404);
        expect((await api.select(bob.token, id, 'all_valid')).status).toBe(404);
        await api.select(alice.token, id, 'none');
        expect((await api.select(alice.token, id, 'all_valid')).body.data.selected).toBe(5);
    });
});
