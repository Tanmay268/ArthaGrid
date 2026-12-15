const router = require('express').Router();
const rateLimit = require('express-rate-limit');
const { shouldSkipRateLimit } = require('../../config/rateLimit');
const controller = require('../../controllers/ai.controller');
const authenticate = require('../../middleware/authenticate');
const { authorize } = require('../../middleware/authorize');
const validate = require('../../middleware/validate');
const v = require('../../validators/ai.validator');

// Each USER gets an hourly allowance. Every chat can use the shared free Gemini quota.
const chatLimiter = rateLimit({
    windowMs: 60 * 60 * 1000, max: Number(process.env.AI_CHATS_PER_HOUR) || 60,
    standardHeaders: true, legacyHeaders: false, skip: shouldSkipRateLimit,
    keyGenerator: (req) => `u:${req.user?._id}`, validate: { keyGeneratorIpFallback: false },
    message: { success: false, error: { message: 'Too many AI requests. Please try again later.' } },
});

router.use(authenticate);
router.use(authorize('write:own_transactions'));

router.get('/status', controller.status);
router.post('/chat', chatLimiter, validate(v.chatSchema), controller.chat);
router.get('/conversations', validate(v.paged, 'query'), controller.listConversations);
router.get('/conversations/:conversationId', validate(v.conversationParam, 'params'), controller.getConversation);
router.delete('/conversations/:conversationId', validate(v.conversationParam, 'params'), controller.deleteConversation);
router.get('/executions/:executionId', validate(v.executionParam, 'params'), controller.getExecution);
router.post('/approvals/:approvalId', validate(v.approvalParam, 'params'), validate(v.decisionSchema), controller.decideApproval);
router.get('/reports', validate(v.paged, 'query'), controller.listReports);
router.get('/reports/:reportId', validate(v.reportParam, 'params'), controller.getReport);
router.delete('/reports/:reportId', validate(v.reportParam, 'params'), controller.deleteReport);

module.exports = router;
