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

module.exports = { listSchema, previewSchema, idParam };
