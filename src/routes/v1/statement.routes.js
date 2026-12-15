const router = require('express').Router();
const rateLimit = require('express-rate-limit');
const { shouldSkipRateLimit } = require('../../config/rateLimit');
const controller = require('../../controllers/statement.controller');
const authenticate = require('../../middleware/authenticate');
const { authorize } = require('../../middleware/authorize');
const validate = require('../../middleware/validate');
const { uploadStatementFile } = require('../../modules/statements/upload/upload.middleware');
const { listSchema, previewSchema, idParam } = require('../../validators/statement.validator');

// Uploads are expensive (parsing), so each USER gets a small hourly allowance.
const uploadLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: Number(process.env.STATEMENT_UPLOADS_PER_HOUR) || 20,
    standardHeaders: true,
    legacyHeaders: false,
    skip: shouldSkipRateLimit,
    keyGenerator: (req) => `u:${req.user?._id}`,
    validate: { keyGeneratorIpFallback: false },
    message: { success: false, error: { message: 'Too many uploads. Please try again later.' } },
});

router.use(authenticate);
router.use(authorize('write:own_transactions'));

router.post('/upload', uploadLimiter, uploadStatementFile, controller.upload);
router.get('/', validate(listSchema, 'query'), controller.list);
router.get('/:statementId', validate(idParam, 'params'), controller.getOne);
router.get('/:statementId/status', validate(idParam, 'params'), controller.status);
router.get('/:statementId/preview', validate(idParam, 'params'), validate(previewSchema, 'query'), controller.preview);
router.delete('/:statementId', validate(idParam, 'params'), controller.remove);

module.exports = router;
