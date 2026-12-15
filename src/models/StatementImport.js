const mongoose = require('mongoose');
const { tenantModel } = require('../config/tenant');
const ownerScope = require('../config/ownerScope');

// One uploaded bank statement and how far processing has got. It stores
// SUMMARY data only; the extracted rows live in StatementRow, and the original
// file is deleted as soon as it has been read.

const STATUSES = [
    'uploaded', 'validating', 'extracting', 'categorizing', 'reviewing',
    'awaiting_confirmation', 'importing', 'completed', 'partially_completed', 'failed', 'cancelled',
];

const stageSchema = new mongoose.Schema({
    name: String,
    status: { type: String, enum: ['running', 'done', 'skipped', 'failed'], default: 'running' },
    startedAt: Date,
    finishedAt: Date,
    note: String,
}, { _id: false });

const statementImportSchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    // Display only. Never used to build a path (the stored file has a random name).
    originalFilename: { type: String, maxLength: 120 },
    fileType: { type: String, enum: ['pdf', 'csv', 'xlsx'], required: true },
    fileSize: Number,
    contentHash: { type: String, index: true }, // sha256 of the file: same file twice => warn, never double-import
    bankName: { type: String, default: null },
    maskedAccountIdentifier: { type: String, default: null },
    statementPeriod: { start: { type: String, default: null }, end: { type: String, default: null } },
    openingBalancePaise: { type: Number, default: null },
    closingBalancePaise: { type: Number, default: null },
    extractionStrategy: { type: String, enum: ['header', 'fallback', null], default: null },
    usedOcr: { type: Boolean, default: false },
    totalRecordsDetected: { type: Number, default: 0 },
    totalRecordsImported: { type: Number, default: 0 },
    duplicateCount: { type: Number, default: 0 },
    reviewRequiredCount: { type: Number, default: 0 },
    totalDebitPaise: { type: Number, default: 0 },
    totalCreditPaise: { type: Number, default: 0 },
    reconciliation: {
        status: { type: String, enum: ['unavailable', 'passed', 'failed', 'partial', null], default: null },
        checked: { type: Number, default: 0 },
        mismatches: { type: Number, default: 0 },
        notes: [String],
    },
    aiConsent: { given: { type: Boolean, default: false }, at: Date },
    aiCategorized: { type: Number, default: 0 },
    processingStatus: { type: String, enum: STATUSES, default: 'uploaded', index: true },
    stages: [stageSchema],
    processingErrors: [{ code: String, message: String, _id: false }],
    importSummary: { type: mongoose.Schema.Types.Mixed, default: null },
}, { timestamps: true });

statementImportSchema.index({ userId: 1, createdAt: -1 });
statementImportSchema.index({ userId: 1, processingStatus: 1 });
statementImportSchema.plugin(ownerScope, { field: 'userId' });

const StatementImport = tenantModel('StatementImport', statementImportSchema);
module.exports = { StatementImport, STATEMENT_STATUSES: STATUSES };
