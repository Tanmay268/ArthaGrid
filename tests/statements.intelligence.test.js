const { applyRules } = require('../src/modules/statements/categorization/rules');
const { normalizedMerchant } = require('../src/modules/statements/categorization/merchant');
const { reconcile } = require('../src/modules/statements/reconciliation/reconcile');
const { assignFingerprints } = require('../src/modules/statements/deduplication/fingerprint');
const { looksRecurring } = require('../src/modules/statements/categorization/recurring');

describe('rules', () => {
    const cat = (t, d) => applyRules(t, d);
    it('categorises common descriptions', () => {
        expect(cat('UPI-SWIGGY-402312345678-FOOD ORDER', 'debit')).toMatchObject({ category: 'food', entryType: 'expense' });
        expect(cat('NEFT CR-SALARY ABC TECHNOLOGIES', 'credit')).toMatchObject({ category: 'salary', entryType: 'income' });
        expect(cat('POS AMAZON SELLER SERVICES', 'debit')).toMatchObject({ category: 'shopping' });
        expect(cat('ATM WDL MUMBAI', 'debit')).toMatchObject({ category: 'other_expense' });
        expect(cat('NETFLIX.COM', 'debit')).toMatchObject({ category: 'entertainment' });
        expect(cat('UBER INDIA', 'debit')).toMatchObject({ category: 'transport' });
        expect(cat('SBI SMS ALERT CHARGES', 'debit')).toMatchObject({ category: 'other_expense' });
    });
    it('does not treat every credit as income', () => {
        expect(cat('UPI/P2A/123/RAHUL', 'credit')).toBeNull();                       // unknown credit: left for review
        expect(cat('REFUND AMAZON ORDER', 'credit')).toMatchObject({ entryType: 'refund' });
        expect(cat('AMAZON PAY CREDIT', 'credit')).toMatchObject({ entryType: 'refund', category: 'shopping' }); // credit from a shop
        expect(cat('REFUND FAILED', 'debit')).toBeNull();                              // a DEBIT is never a received refund
    });
    it('spots transfers between own accounts', () => {
        expect(cat('TRF TO SELF SB 1234', 'debit')).toMatchObject({ entryType: 'transfer' });
        expect(cat('OWN ACCOUNT TRANSFER', 'credit')).toMatchObject({ entryType: 'transfer', category: 'other_income' });
    });
    it('normalises merchants for learning and recurrence', () => {
        expect(normalizedMerchant({ description: 'UPI-SWIGGY-402312345678-FOOD ORDER' })).toBe('swiggy food order');
        expect(normalizedMerchant({ counterparty: 'RAHUL KUMAR' })).toBe('rahul kumar');
        expect(normalizedMerchant({ description: '1234 5678' })).toBeNull();
    });
});

const R = (index, direction, amountPaise, balancePaise, extra = {}) => ({ _id: `r${index}`, index, direction, amountPaise, balancePaise, reviewReasons: [], ...extra });

describe('reconciliation', () => {
    it('passes when every running balance follows', () => {
        const r = reconcile([R(1, 'debit', 500, 12500), R(2, 'credit', 3000, 15500), R(3, 'debit', 1000, 14500)], { openingPaise: 13000, closingPaise: 14500 });
        expect(r).toMatchObject({ status: 'passed', mismatches: 0, checked: 4 });
    });
    it('flags the row that does not follow, without changing any amount', () => {
        const rows = [R(1, 'debit', 500, 12500), R(2, 'credit', 3000, 15500), R(3, 'debit', 1000, 14000)];
        const r = reconcile(rows, { openingPaise: 13000 });
        expect(r.status).toBe('partial');
        const bad = r.updates.find((u) => u._id === 'r3');
        expect(bad.set).toMatchObject({ reconcileStatus: 'mismatch', needsReview: true });
        expect(bad.set.reviewReasons).toContain('balance_mismatch');
        expect(JSON.stringify(r.updates)).not.toMatch(/amountPaise/); // amounts untouched
        expect(r.notes.join(' ')).toMatch(/Row 3/);
    });
    it('copes with newest-first statements', () => {
        const rows = [R(1, 'debit', 1000, 14500), R(2, 'credit', 3000, 15500), R(3, 'debit', 500, 12500)];
        const r = reconcile(rows, { openingPaise: 13000, closingPaise: 14500 });
        expect(r.status).toBe('passed');
        expect(r.notes[0]).toMatch(/newest/);
    });
    it('reports "unavailable" (not "failed") when there are no balances', () => {
        expect(reconcile([R(1, 'debit', 500, null), R(2, 'credit', 3000, null)]).status).toBe('unavailable');
    });
    it('fills a missing direction ONLY when the balance proves it', () => {
        const rows = [R(1, 'debit', 500, 12500), R(2, null, 3000, 15500), R(3, null, 777, 15500 + 1)];
        const r = reconcile(rows);
        const filled = r.updates.find((u) => u._id === 'r2');
        expect(filled.set).toMatchObject({ direction: 'credit', directionSource: 'balance', creditPaise: 3000 });
        expect(r.updates.find((u) => u._id === 'r3')?.set.direction).toBeUndefined(); // delta 1 != 777: not guessed
    });
});

describe('fingerprints', () => {
    const row = (i, desc, amt = 10000) => ({ _id: `f${i}`, index: i, transactionDate: '2026-12-01', direction: 'debit', amountPaise: amt, rawDescription: desc });
    it('is the same for the same transaction in another statement, ignoring reference numbers', () => {
        const a = assignFingerprints([row(1, 'UPI-COFFEE-402312345678')], { userId: 'u1', accountScope: 'XXXX1' });
        const b = assignFingerprints([{ ...row(9, 'UPI-COFFEE-999999999999') }], { userId: 'u1', accountScope: 'XXXX1' });
        expect([...a.values()][0]).toBe([...b.values()][0]);
    });
    it('differs by user, account, amount and gives identical same-day payments different numbers', () => {
        const base = [...assignFingerprints([row(1, 'COFFEE')], { userId: 'u1', accountScope: 'A' }).values()][0];
        expect([...assignFingerprints([row(1, 'COFFEE')], { userId: 'u2', accountScope: 'A' }).values()][0]).not.toBe(base);
        expect([...assignFingerprints([row(1, 'COFFEE')], { userId: 'u1', accountScope: 'B' }).values()][0]).not.toBe(base);
        expect([...assignFingerprints([row(1, 'COFFEE', 20000)], { userId: 'u1', accountScope: 'A' }).values()][0]).not.toBe(base);
        const two = [...assignFingerprints([row(1, 'COFFEE'), row(2, 'COFFEE')], { userId: 'u1', accountScope: 'A' }).values()];
        expect(two[0]).not.toBe(two[1]);
        expect(two[0].endsWith('#1') && two[1].endsWith('#2')).toBe(true);
    });
});

describe('recurring', () => {
    const day = 86400000; const t0 = Date.parse('2026-01-05T12:00:00Z');
    it('detects monthly steady payments', () => {
        expect(looksRecurring([0, 30, 61].map((d) => ({ ms: t0 + d * day, paise: 19900 })))).toBe(true);
    });
    it('does not flag irregular or varying payments', () => {
        expect(looksRecurring([0, 5, 40].map((d) => ({ ms: t0 + d * day, paise: 19900 })))).toBe(false);
        expect(looksRecurring([0, 30, 60].map((d, i) => ({ ms: t0 + d * day, paise: 10000 * (i + 1) })))).toBe(false);
        expect(looksRecurring([{ ms: t0, paise: 100 }])).toBe(false);
    });
});
