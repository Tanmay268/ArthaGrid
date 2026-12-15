const mongoose = require('mongoose');
const { tenantModel } = require('../config/tenant');
const ownerScope = require('../config/ownerScope');

// "When I see this merchant, I categorise it like this." Learned from the
// user's own corrections and used first on later statements. Strictly per
// user: one person's habits are never applied to another person.
const schema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    normalizedMerchant: { type: String, required: true },
    entryType: { type: String, enum: ['income', 'expense'], required: true },
    category: { type: String, required: true },
    timesConfirmed: { type: Number, default: 1 },
}, { timestamps: true });

schema.index({ userId: 1, normalizedMerchant: 1, entryType: 1 }, { unique: true });
schema.plugin(ownerScope, { field: 'userId' });

const TransactionCategoryMapping = tenantModel('TransactionCategoryMapping', schema);
module.exports = { TransactionCategoryMapping };
