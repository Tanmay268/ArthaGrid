const mongoose = require('mongoose');
const { ownerScopeUserId } = require('./tenant');

// Mongoose plugin: makes a model PRIVATE TO ITS OWNER.
//
// Instead of trusting every service to remember `{ createdBy: userId }`, the
// filter is added here, once, to every read/update/delete/aggregate. A new
// service (or an AI tool) that forgets to filter still can't see anyone else's
// rows. The user comes from the request context set in middleware/authenticate.js.
//
// When there is no scope (seed scripts, cron jobs, runUnscoped(), the shared
// demo sandbox) nothing is added — see ownerScopeUserId() in config/tenant.js.

const QUERY_OPS = /^(find|count|distinct|update|delete|replace)/;

module.exports = function ownerScope(schema, { field = 'createdBy' } = {}) {
    schema.pre(QUERY_OPS, function () {
        const userId = ownerScopeUserId();
        if (userId) this.where({ [field]: userId });
    });

    // aggregate() skips query hooks, so prepend a $match to the pipeline.
    schema.pre('aggregate', function () {
        const userId = ownerScopeUserId();
        if (userId) this.pipeline().unshift({ $match: { [field]: new mongoose.Types.ObjectId(userId) } });
    });
};
