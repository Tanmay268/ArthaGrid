const mongoose = require('mongoose');
const { tenantModel } = require('../config/tenant');
const ownerScope = require('../config/ownerScope');
const ledgerKinds = require('../config/ledgerKinds');

const TRANSACTION_TYPES = ['income', 'expense'];

const INCOME_CATEGORIES = ['salary', 'freelance', 'investment', 'gift', 'other_income'];
const EXPENSE_CATEGORIES = [
    'food', 'transport', 'housing', 'utilities', 'healthcare',
    'entertainment', 'education', 'shopping', 'other_expense',
];

// Kept as one combined list (same order as before) since existing schemas/
// validators reference CATEGORIES directly — INCOME_CATEGORIES and
// EXPENSE_CATEGORIES are additive, for features (budgets, recurring
// detection) that only care about one side.
const CATEGORIES = [...INCOME_CATEGORIES, ...EXPENSE_CATEGORIES];

const transactionSchema = new mongoose.Schema(
    {
        amount: {
            type: Number,
            required: [true, 'Amount is required'],
            min: [0.01, 'Amount must be greater than 0'],
        },
        type: {
            type: String,
            enum: { values: TRANSACTION_TYPES, message: `{VALUE} is not a valid type` },
            required: [true, 'Type is required'],
        },
        category: {
            type: String,
            enum: { values: CATEGORIES, message: `{VALUE} is not a valid category` },
            required: [true, 'Category is required'],
        },
        merchant: {
            type: String,
            trim: true,
            maxLength: [100, 'Merchant cannot exceed 100 characters'],
            default: null,
        },
        date: {
            type: Date,
            required: [true, 'Date is required'],
            default: Date.now(),
        },
        description: {
            type: String,
            trim: true,
            maxLength: [500, 'Description cannot exceed 500 characters'],
            default: '',
        },
        // ── Provenance (ArthaGrid 2.0): where did this record come from? ──────
        // Manual entries keep the defaults, so nothing about them changes.
        source: { type: String, enum: ['manual', 'bank_statement', 'system_generated'], default: 'manual' },
        // regular = normal income/expense. transfer = money moved between the
        // user's own accounts (kept visible, but NOT counted as income/expense).
        // refund = money coming back for an earlier expense (netted against expenses).
        kind: { type: String, enum: ['regular', 'transfer', 'refund'], default: 'regular' },
        isTransfer: { type: Boolean, default: false },
        transferGroupId: { type: String, default: null },
        statementImportId: { type: mongoose.Schema.Types.ObjectId, ref: 'StatementImport', default: null },
        sourceTransactionReference: { type: String, default: null },
        accountIdentifier: { type: String, default: null }, // masked, e.g. XXXX6789
        fingerprint: { type: String, default: null },
        importedAt: { type: Date, default: null },
        categorySource: { type: String, enum: ['rule', 'merchant_map', 'user', 'classifier', 'gemini', 'manual', null], default: null },
        reviewStatus: { type: String, enum: ['approved', 'needs_review', null], default: null },
        createdBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            required: [true, 'User is required'],
        },
        updatedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            default: null,
        },
        isDeleted: {
            type: Boolean,
            default: false,
            select: false,
        },
        deletedAt: {
            type: Date,
            default: null,
            select: false,
        },
        deletedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            default: null,
            select: false,
        },
    },
    {
        timestamps: true,
    }
);

//Index for the most common query patterns — date range + type filtering
transactionSchema.index({ date: -1 });  // -1 means descending(i.e latest first)
transactionSchema.index({ type: 1, category: 1 });
transactionSchema.index({ createdBy: 1, date: -1 });
transactionSchema.index({ merchant: 1 });  // used by recurring-expense detection
// A statement can be imported again (or overlap another) without creating
// the same transaction twice. Partial: manual entries have no fingerprint.
transactionSchema.index(
  { createdBy: 1, fingerprint: 1 },
  { unique: true, partialFilterExpression: { fingerprint: { $type: 'string' } } }
);
transactionSchema.index({ createdBy: 1, statementImportId: 1 });
transactionSchema.index({ createdBy: 1, sourceTransactionReference: 1 }, { sparse: true });

//Global query middleware — auto-exclude soft-deleted records
// This runs before every find, findOne, findOneAndUpdate etc.
transactionSchema.pre(/^find/, function () {
  this.where({ isDeleted: { $ne: true } });
});

// Every query on this model is automatically limited to the signed-in user's
// own rows (decisions.md #28) — see config/ownerScope.js.
transactionSchema.plugin(ownerScope);
// Analytics (aggregations) skip transfers and net refunds against expenses — see config/ledgerKinds.js.
transactionSchema.plugin(ledgerKinds);

//convert schema to working model to enable CRUD operations
const Transaction = tenantModel('Transaction', transactionSchema);

module.exports = { Transaction, TRANSACTION_TYPES, CATEGORIES, INCOME_CATEGORIES, EXPENSE_CATEGORIES };
