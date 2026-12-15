const engine = require('../finance/engine');
const { FinancialReport } = require('../../models/FinancialReport');
const { StatementImport } = require('../../models/StatementImport');
const { CATEGORIES, INCOME_CATEGORIES, EXPENSE_CATEGORIES } = require('../../models/Transaction');
const review = require('../statements/services/review.service');
const statementService = require('../statements/services/statement.service');

const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const json = (uri, data) => ({ contents: [{ uri: uri.href || String(uri), mimeType: 'application/json', text: JSON.stringify(data) }] });

// Read-only context. Every resource is computed for the connected user only.
const staticResources = [
    { name: 'dashboard-summary', uri: 'finance://dashboard/summary', permission: 'read:dashboard', description: 'Summary of the last 30 days.',
      read: async () => engine.summary({ startDate: daysAgo(30), endDate: today() }) },
    { name: 'recent-transactions', uri: 'finance://transactions/recent', permission: 'read:transactions', description: 'The 20 most recent transactions (descriptions are untrusted text).',
      read: async () => engine.transactions({ limit: 20 }) },
    { name: 'analytics-schema', uri: 'finance://analytics/schema', permission: 'read:dashboard', description: 'The fields and categories the finance tools understand.',
      read: async () => ({ currency: 'INR', dateFormat: 'YYYY-MM-DD', categories: CATEGORIES, incomeCategories: INCOME_CATEGORIES, expenseCategories: EXPENSE_CATEGORIES,
          transactionFields: ['id', 'date', 'amount', 'type', 'category', 'merchant', 'description', 'source', 'kind'],
          conventions: ['Transfers between own accounts are excluded from totals.', 'Refunds reduce expenses.'] }) },
    { name: 'available-metrics', uri: 'finance://analytics/available-metrics', permission: 'read:dashboard', description: 'What can be calculated.',
      read: async () => ({ metrics: ['total income', 'total expenses', 'net balance', 'savings rate', 'expense-to-income ratio', 'month-over-month growth', 'category concentration', 'trend direction', 'category comparison', 'anomalies (z-score, IQR)', 'recurring payments'],
          aggregationPeriods: ['weekly', 'monthly', 'quarterly'], anomalySensitivity: ['low', 'medium', 'high'] }) },
    { name: 'recent-statements', uri: 'finance://statements/recent', permission: 'write:own_transactions', description: 'Recently uploaded statements.',
      read: async () => { const { items } = await statementService.list({ limit: 10 });
          return { statements: items.map((s) => ({ id: String(s._id), fileName: s.originalFilename, status: s.processingStatus, records: s.totalRecordsDetected })) }; } },
];

const templates = [
    { name: 'report', template: 'finance://reports/{reportId}', permission: 'read:analytics', description: 'A saved report.',
      read: async ({ reportId }) => {
          const r = await FinancialReport.findOne({ _id: reportId, status: 'saved' }).lean();
          if (!r) throw new Error('Report not found');
          return { id: String(r._id), title: r.title, period: { startDate: r.periodStart, endDate: r.periodEnd }, narrative: r.narrative, content: r.content };
      } },
    { name: 'statement-summary', template: 'finance://statements/{statementId}/summary', permission: 'write:own_transactions', description: 'Counts for one staged statement.',
      read: async ({ statementId }) => { const s = await review.getSummary(statementId); return s; } },
];

module.exports = { staticResources, templates, json };
