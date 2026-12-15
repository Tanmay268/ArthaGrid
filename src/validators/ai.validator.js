const Joi = require('joi');
const id = Joi.string().hex().length(24).required();

const chatSchema = Joi.object({
    message: Joi.string().trim().min(2).max(1000).required(),
    conversationId: Joi.string().hex().length(24),
    aiConsent: Joi.boolean().default(false),
});
const paged = Joi.object({ page: Joi.number().integer().min(1).default(1), limit: Joi.number().integer().min(1).max(50).default(20) });
const conversationParam = Joi.object({ conversationId: id });
const executionParam = Joi.object({ executionId: id });
const approvalParam = Joi.object({ approvalId: id });
const reportParam = Joi.object({ reportId: id });
const decisionSchema = Joi.object({ decision: Joi.string().valid('approve', 'reject').required() });

module.exports = { chatSchema, paged, conversationParam, executionParam, approvalParam, reportParam, decisionSchema };
