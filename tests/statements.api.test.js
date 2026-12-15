const fs = require('fs');
const os = require('os');
const path = require('path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-api-'));
process.env.STATEMENT_TEMP_DIRECTORY = path.join(tmp, 'uploads');

const request = require('supertest');
const app = require('../src/app');
const db = require('./testUtils/db');
const { createUserWithToken } = require('./testUtils/factories');
const { waitForAllJobs } = require('../src/modules/statements/services/statement.service');
const { StatementRow } = require('../src/models/StatementRow');
const { runUnscoped, runWithTenant, DEMO } = require('../src/config/tenant');
const fx = require('./fixtures/statements');

beforeAll(async () => db.connect());
// Background jobs must finish before the database is wiped, or they leak rows into the next test.
afterEach(async () => { await waitForAllJobs(); await db.clearDatabase(); });
afterAll(async () => { await db.closeDatabase(); fs.rmSync(tmp, { recursive: true, force: true }); });

const upload = (token, file, name) => request(app).post('/api/v1/statements/upload').set('Authorization', `Bearer ${token}`).attach('file', file, name);
const get = (url, token) => request(app).get(url).set('Authorization', `Bearer ${token}`);
const uploadsDir = () => (fs.existsSync(process.env.STATEMENT_TEMP_DIRECTORY) ? fs.readdirSync(process.env.STATEMENT_TEMP_DIRECTORY) : []);

describe('statement upload API', () => {
    it('accepts a CSV, processes it in the background and exposes real status + preview', async () => {
        const { token } = await createUserWithToken({ role: 'viewer' }); // every role may import its OWN statements
        const res = await upload(token, Buffer.from(fx.csvText()), 'my december.csv');
        expect(res.status).toBe(202);
        expect(JSON.stringify(res.body)).not.toContain(tmp); // no server paths leak
        const id = res.body.data.id;

        await waitForAllJobs();
        const status = (await get(`/api/v1/statements/${id}/status`, token)).body.data;
        expect(status.status).toBe('awaiting_confirmation');
        expect(status.finished).toBe(true);
        expect(status.stages.map((s) => s.name)).toEqual(expect.arrayContaining(['validating', 'extracting']));

        const detail = (await get(`/api/v1/statements/${id}`, token)).body.data;
        expect(detail).toMatchObject({
            bankName: 'HDFC Bank', maskedAccountIdentifier: 'XXXX6789', totalRecordsDetected: 5,
            totalDebitPaise: 850000, totalCreditPaise: 3000000, openingBalancePaise: 1300000,
            statementPeriod: { start: '2026-12-01', end: '2026-12-05' },
        });
        expect(detail.contentHash).toBeUndefined();

        const preview = (await get(`/api/v1/statements/${id}/preview`, token)).body.data;
        expect(preview.rows).toHaveLength(5);
        expect(preview.rows[1]).toMatchObject({ direction: 'credit', amountPaise: 3000000, transactionDate: '2026-12-02' });
        expect(preview.rows[0].userId).toBeUndefined();
        expect(uploadsDir()).toEqual([]); // the original file is already deleted
    });

    it('processes xlsx and pdf uploads too', async () => {
        const { token } = await createUserWithToken({ role: 'analyst' });
        await fx.writeXlsx(path.join(tmp, 'a.xlsx'));
        await fx.writePdf(path.join(tmp, 'a.pdf'));
        const ids = [
            (await upload(token, path.join(tmp, 'a.xlsx'), 'a.xlsx')).body.data.id,
            (await upload(token, path.join(tmp, 'a.pdf'), 'a.pdf')).body.data.id,
        ];
        await waitForAllJobs();
        for (const id of ids) expect((await get(`/api/v1/statements/${id}`, token)).body.data.totalRecordsDetected).toBe(5);
    });

    it('rejects bad uploads and leaves nothing on disk', async () => {
        const { token } = await createUserWithToken({ role: 'viewer' });
        expect((await upload(token, Buffer.from('MZ binary'), 'evil.exe')).status).toBe(415);
        expect((await upload(token, Buffer.from('MZ\x90 not a pdf'), 'fake.pdf')).status).toBe(400);
        expect((await upload(token, Buffer.from(''), 'empty.csv')).status).toBe(400);
        expect((await request(app).post('/api/v1/statements/upload').set('Authorization', `Bearer ${token}`)).status).toBe(400);
        expect(uploadsDir()).toEqual([]);
    });

    it('requires login', async () => {
        expect((await request(app).post('/api/v1/statements/upload')).status).toBe(401);
        expect((await request(app).get('/api/v1/statements')).status).toBe(401);
    });

    it('fails clearly (not silently) when a file has no transactions or is a scan', async () => {
        const { token } = await createUserWithToken({ role: 'viewer' });
        const a = (await upload(token, Buffer.from('hello,world\n1,2'), 'x.csv')).body.data.id;
        await fx.writePdf(path.join(tmp, 'scan.pdf'), { noText: true });
        const b = (await upload(token, path.join(tmp, 'scan.pdf'), 'scan.pdf')).body.data.id;
        await waitForAllJobs();
        const sa = (await get(`/api/v1/statements/${a}`, token)).body.data;
        const sb = (await get(`/api/v1/statements/${b}`, token)).body.data;
        expect(sa.processingStatus).toBe('failed');
        expect(sa.processingErrors[0].code).toBe('NO_TRANSACTIONS');
        expect(sb.processingStatus).toBe('failed');
        expect(sb.processingErrors[0].code).toBe('OCR_NOT_AVAILABLE');
        expect(uploadsDir()).toEqual([]);
    });

    it('warns when the same file is uploaded twice', async () => {
        const { token } = await createUserWithToken({ role: 'viewer' });
        await upload(token, Buffer.from(fx.csvText()), 'a.csv');
        await waitForAllJobs();
        const again = await upload(token, Buffer.from(fx.csvText()), 'b.csv');
        expect(again.status).toBe(202);
        expect(again.body.warning).toMatch(/uploaded this exact file/);
    });

    it("keeps statements private: other users get 404 and see nothing", async () => {
        const alice = await createUserWithToken({ role: 'viewer' });
        const bob = await createUserWithToken({ role: 'viewer' });
        const id = (await upload(alice.token, Buffer.from(fx.csvText()), 'a.csv')).body.data.id;
        await waitForAllJobs();
        for (const url of [`/api/v1/statements/${id}`, `/api/v1/statements/${id}/status`, `/api/v1/statements/${id}/preview`]) {
            expect((await get(url, bob.token)).status).toBe(404);
        }
        expect((await request(app).delete(`/api/v1/statements/${id}`).set('Authorization', `Bearer ${bob.token}`)).status).toBe(404);
        expect((await get('/api/v1/statements', bob.token)).body.items).toHaveLength(0);
        expect((await get('/api/v1/statements', alice.token)).body.items).toHaveLength(1);
        expect(await runUnscoped(() => StatementRow.countDocuments({}))).toBe(5);
    });

    it('deletes a statement together with its staged rows', async () => {
        const { token } = await createUserWithToken({ role: 'viewer' });
        const id = (await upload(token, Buffer.from(fx.csvText()), 'a.csv')).body.data.id;
        await waitForAllJobs();
        expect((await request(app).delete(`/api/v1/statements/${id}`).set('Authorization', `Bearer ${token}`)).status).toBe(200);
        expect(await runUnscoped(() => StatementRow.countDocuments({}))).toBe(0);
        expect((await get(`/api/v1/statements/${id}`, token)).status).toBe(404);
    });

    it('blocks uploads on shared demo accounts', async () => {
        let token;
        await runWithTenant(DEMO, async () => { ({ token } = await createUserWithToken({ role: 'admin', demo: true })); });
        const res = await upload(token, Buffer.from(fx.csvText()), 'a.csv');
        expect(res.status).toBe(403);
        expect(res.body.error.details[0].code).toBe('DEMO_RESTRICTED');
    });

    it('validates ids', async () => {
        const { token } = await createUserWithToken({ role: 'viewer' });
        expect((await get('/api/v1/statements/not-an-id/status', token)).status).toBe(400);
    });
});
