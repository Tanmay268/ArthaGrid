const mongoose = require('mongoose');
const { tenantModel } = require('../config/tenant');
const ownerScope = require('../config/ownerScope');

// The visible record of ONE AI request: which agents ran, which tools they called,
// how long each took, whether Gemini was used or we fell back to plain code.
// It stores tool NAMES, arguments (dates, limits) and sizes, never the user's
// question text or any transaction text.
const stepSchema = new mongoose.Schema({
    type: { type: String, enum: ['route', 'agent', 'tool', 'llm', 'fallback', 'guard'], required: true },
    name: String,
    agent: String,
    status: { type: String, enum: ['ok', 'error', 'skipped'], default: 'ok' },
    args: mongoose.Schema.Types.Mixed,
    note: String,
    durationMs: Number,
    at: { type: Date, default: Date.now },
}, { _id: false });

const schema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    conversationId: { type: mongoose.Schema.Types.ObjectId, index: true },
    status: { type: String, enum: ['running', 'completed', 'failed'], default: 'running' },
    intent: String,
    agents: [String],
    mode: { type: String, enum: ['ai', 'deterministic'], default: 'deterministic' },
    fallbackReason: { type: String, default: null },
    aiConsent: { type: Boolean, default: false },
    steps: [stepSchema],
    llmCalls: { type: Number, default: 0 },
    toolCalls: { type: Number, default: 0 },
    tokens: { input: { type: Number, default: 0 }, output: { type: Number, default: 0 } },
    unverifiedNumbers: [Number],
    pendingApproval: { kind: String, approvalId: String, reportId: String },
    error: { code: String, message: String },
    durationMs: Number,
    expiresAt: { type: Date, default: () => new Date(Date.now() + 30 * 24 * 3600_000), index: { expireAfterSeconds: 0 } },
}, { timestamps: true });
schema.index({ userId: 1, createdAt: -1 });
schema.plugin(ownerScope, { field: 'userId' });

module.exports = { AgentExecution: tenantModel('AgentExecution', schema) };
