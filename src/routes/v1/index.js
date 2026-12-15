const router = require('express').Router();

router.use('/auth', require('./auth.routes'));
router.use('/transactions', require('./transaction.routes'));
router.use('/dashboard', require('./dashboard.routes'));
router.use('/users', require('./user.routes'));
router.use('/budgets', require('./budget.routes'));
router.use('/analytics', require('./analytics.routes'));
router.use('/copilot', require('./copilot.routes'));
router.use('/ai', require('./ai.routes'));
router.use('/mcp', require('./mcp.routes'));
router.use('/statements', require('./statement.routes'));
router.use('/admin', require('./admin.routes'));
router.use('/internal', require('./internal.routes'));

module.exports = router;
