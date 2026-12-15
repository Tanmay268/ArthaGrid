const mongoose = require('mongoose');
const { tenantModel } = require('../config/tenant');
const { EXPENSE_CATEGORIES } = require('./Transaction');
const ownerScope = require('../config/ownerScope');

// Budgets belong to the user who created them (decisions.md #28), one per
// category per user. Only
// expense categories make sense here — there's no such thing as an income
// "budget".
const budgetSchema = new mongoose.Schema(
    {
        category: {
            type: String,
            enum: { values: EXPENSE_CATEGORIES, message: `{VALUE} is not a valid expense category` },
            required: [true, 'Category is required'],
        },
        monthlyLimit: {
            type: Number,
            required: [true, 'Monthly limit is required'],
            min: [0.01, 'Monthly limit must be greater than 0'],
        },
        isActive: {
            type: Boolean,
            default: true,
        },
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
    },
    {
        timestamps: true,
    }
);

budgetSchema.index({ createdBy: 1, category: 1 }, { unique: true }); // one budget per category per user
budgetSchema.plugin(ownerScope);

const Budget = tenantModel('Budget', budgetSchema);

module.exports = { Budget };
