const Joi = require('joi');

const listSchema = Joi.object({
    page: Joi.number().integer().min(1).default(1),
    limit: Joi.number().integer().min(1).max(100).default(20),
});
const previewSchema = Joi.object({
    page: Joi.number().integer().min(1).default(1),
    limit: Joi.number().integer().min(1).max(200).default(100),
    filter: Joi.string().valid('review', 'duplicates', 'uncategorized'),
});
const idParam = Joi.object({ statementId: Joi.string().hex().length(24).required() });

const { CATEGORIES } = require('../models/Transaction');
const rowParams = Joi.object({
    statementId: Joi.string().hex().length(24).required(),
    rowId: Joi.string().hex().length(24).required(),
});
const patchRowSchema = Joi.object({
    transactionDate: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/),
    description: Joi.string().trim().max(500).allow(''),
    category: Joi.string().valid(...CATEGORIES),
    entryType: Joi.string().valid('income', 'expense', 'transfer', 'refund'),
    direction: Joi.string().valid('debit', 'credit'),
    selected: Joi.boolean(),
    excluded: Joi.boolean(),
}).min(1);
const selectionSchema = Joi.object({ mode: Joi.string().valid('all_valid', 'none').required() });
const reprocessSchema = Joi.object({ aiConsent: Joi.boolean() });
const confirmSchema = Joi.object({ approvalId: Joi.string().hex().length(24).required() });

module.exports = { listSchema, previewSchema, idParam, rowParams, patchRowSchema, selectionSchema, reprocessSchema, confirmSchema };
