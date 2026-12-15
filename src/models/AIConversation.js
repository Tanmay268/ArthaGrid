const mongoose = require('mongoose');
const { tenantModel } = require('../config/tenant');
const ownerScope = require('../config/ownerScope');

// A chat with the AI Analyst. Belongs to one user. Expires after 90 days of silence.
const messageSchema = new mongoose.Schema({
    role: { type: String, enum: ['user', 'assistant'], required: true },
    text: { type: String, maxLength: 8000, required: true },
    executionId: { type: mongoose.Schema.Types.ObjectId, default: null },
    at: { type: Date, default: Date.now },
}, { _id: false });

const schema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    title: { type: String, maxLength: 80 },
    messages: { type: [messageSchema], default: [] },
    lastActivityAt: { type: Date, default: Date.now, index: { expireAfterSeconds: 90 * 24 * 3600 } },
}, { timestamps: true });
schema.index({ userId: 1, lastActivityAt: -1 });
schema.plugin(ownerScope, { field: 'userId' });

module.exports = { AIConversation: tenantModel('AIConversation', schema) };
