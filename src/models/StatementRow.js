const mongoose = require('mongoose');
const { tenantModel } = require('../config/tenant');
const ownerScope = require('../config/ownerScope');

// One extracted transaction waiting for the user's review. These are STAGING
// rows: they never count in the dashboard. Only the import service copies the
// approved ones into the real Transaction collection.
const rowSchema = new mongoose.Schema({
    importId: { type: mongoose.Schema.Types.ObjectId, ref: 'StatementImport', required: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    index: { type: Number, required: true },            // 1-based order in the statement
    sourceRef: String,                                    // "page 2, line 7" / "row 12"

    transactionDate: { type: String, default: null },     // 'YYYY-MM-DD'
    valueDate: { type: String, default: null },
    rawDescription: { type: String, default: '' },        // exactly as printed
    description: { type: String, default: '' },           // cleaned for display
    direction: { type: String, enum: ['debit', 'credit', null], default: null },
    directionSource: String,
    debitPaise: { type: Number, default: 0 },             // integer paise: exact
    creditPaise: { type: Number, default: 0 },
    amountPaise: { type: Number, default: null },
    balancePaise: { type: Number, default: null },
    referenceNumber: { type: String, default: null },
    paymentMode: { type: String, default: null },
    counterparty: { type: String, default: null },
    currency: { type: String, default: 'INR' },
    confidence: Number,                                   // rule-based extraction confidence, not a probability
    flags: [String],

    // Filled in by the intelligence steps
    entryType: { type: String, enum: ['income', 'expense', 'transfer', 'refund', null], default: null },
    category: { type: String, default: null },
    categorySource: { type: String, enum: ['rule', 'merchant_map', 'user', 'classifier', 'gemini', null], default: null },
    categoryConfidence: { type: Number, default: null },
    categoryNote: { type: String, default: null },
    merchant: { type: String, default: null },
    isRecurring: { type: Boolean, default: false },
    transferGroup: { type: String, default: null },
    fingerprint: { type: String, default: null },
    duplicateStatus: { type: String, enum: ['new', 'exact', 'probable', 'overlap'], default: 'new' },
    duplicateOfId: { type: mongoose.Schema.Types.ObjectId, default: null },
    duplicateReason: { type: String, default: null },
    reconcileStatus: { type: String, enum: ['ok', 'mismatch', 'unchecked'], default: 'unchecked' },
    needsReview: { type: Boolean, default: false },
    reviewReasons: [String],

    // The user's decisions
    selected: { type: Boolean, default: true },
    excluded: { type: Boolean, default: false },
    userEdited: { type: Boolean, default: false },
    imported: { type: Boolean, default: false },
    importedTransactionId: { type: mongoose.Schema.Types.ObjectId, default: null },

    expiresAt: { type: Date, index: { expireAfterSeconds: 0 } },
}, { timestamps: true });

rowSchema.index({ importId: 1, index: 1 }, { unique: true });
rowSchema.index({ userId: 1, fingerprint: 1 });
rowSchema.plugin(ownerScope, { field: 'userId' });

const StatementRow = tenantModel('StatementRow', rowSchema);
module.exports = { StatementRow };
