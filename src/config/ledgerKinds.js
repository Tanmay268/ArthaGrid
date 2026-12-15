// Mongoose plugin for the Transaction model. Two rules that every analytics
// aggregation (dashboard, analytics, budgets, reports, rollups…) must follow:
//
//  1. TRANSFERS ARE NOT INCOME OR EXPENSE. Moving ₹5,000 between your own
//     accounts does not make you richer or poorer, so rows with isTransfer = true
//     are left out of every aggregation.
//  2. REFUNDS REDUCE EXPENSES. A refund is stored as an incoming amount (kind =
//     'refund') but analytics treat it as a NEGATIVE expense, so a ₹500 refund
//     on shopping lowers shopping spend instead of inflating "income".
//
// Doing it here, once, means no individual report can forget. The transaction
// LIST and the running balance use find(), which this does not touch, so the user
// still sees every record. Pass `.option({ includeTransfers: true })`-style
// behaviour by putting the marker stage { $match: { $comment: 'ledger:all' } }
// in a pipeline.

const ALL_MARKER = 'ledger:all';

module.exports = function ledgerKinds(schema) {
    schema.pre('aggregate', function () {
        const pipeline = this.pipeline();
        const marker = pipeline.findIndex((st) => st.$match && st.$match.$comment === ALL_MARKER);
        if (marker !== -1) { pipeline.splice(marker, 1); return; } // explicit opt-out

        // Insert AFTER any owner-scope $match so that stays first.
        let at = 0;
        while (pipeline[at]?.$match && (pipeline[at].$match.createdBy !== undefined)) at += 1;

        pipeline.splice(at, 0,
            { $match: { isTransfer: { $ne: true } } },
            {
                $addFields: {
                    type: { $cond: [{ $eq: ['$kind', 'refund'] }, 'expense', '$type'] },
                    amount: { $cond: [{ $eq: ['$kind', 'refund'] }, { $multiply: ['$amount', -1] }, '$amount'] },
                },
            }
        );
    });
};
module.exports.ALL_MARKER = ALL_MARKER;
