const mongoose = require('mongoose');
const { tenantModel } = require('../config/tenant');
const ownerScope = require('../config/ownerScope');

// A human "yes" for ONE specific, already-prepared action (a statement import,
// saving a report...). It is created by the server when the user asks to
// review, and it is only accepted if:
//   * it belongs to the person using it            (owner scope)
//   * it has not expired                           (expiresAt)
//   * it has not been used before                  (atomic status flip)
//   * the data it covers is exactly what was shown (payloadHash)
// An AI agent can PROPOSE an action but can never create or use an approval:
// there is no code path from the model layer to these methods.
const schema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    kind: { type: String, enum: ['statement_import', 'save_report'], required: true },
    resourceId: { type: mongoose.Schema.Types.ObjectId, required: true },
    payloadHash: { type: String, required: true },
    summary: { type: mongoose.Schema.Types.Mixed },
    status: { type: String, enum: ['pending', 'used', 'cancelled'], default: 'pending' },
    expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 3600 } }, // purged an hour after expiry
    usedAt: Date,
}, { timestamps: true });

schema.index({ userId: 1, kind: 1, resourceId: 1, status: 1 });
schema.plugin(ownerScope, { field: 'userId' });

const AgentApproval = tenantModel('AgentApproval', schema);
module.exports = { AgentApproval };
