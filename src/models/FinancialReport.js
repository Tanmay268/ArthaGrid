const mongoose = require('mongoose');
const { tenantModel } = require('../config/tenant');
const ownerScope = require('../config/ownerScope');

// A saved report. The content is ALWAYS computed by the finance engine on the
// server; a language model can ask for a report to be saved but can never
// supply its numbers. It is only "saved" after the user approves.
const schema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    reportType: { type: String, enum: ['monthly', 'quarterly', 'expense_analysis', 'anomaly_investigation', 'financial_health', 'statement_analysis'], default: 'monthly' },
    title: { type: String, maxLength: 160 },
    periodStart: String,
    periodEnd: String,
    content: { type: mongoose.Schema.Types.Mixed, required: true },
    narrative: { type: String, default: null },          // AI-written explanation of the numbers (optional)
    status: { type: String, enum: ['pending_approval', 'saved'], default: 'pending_approval' },
    executionId: { type: mongoose.Schema.Types.ObjectId, default: null },
    expiresAt: { type: Date, index: { expireAfterSeconds: 0 } }, // pending drafts vanish; cleared when saved
}, { timestamps: true });

schema.index({ userId: 1, createdAt: -1 });
schema.plugin(ownerScope, { field: 'userId' });

const FinancialReport = tenantModel('FinancialReport', schema);
module.exports = { FinancialReport };
