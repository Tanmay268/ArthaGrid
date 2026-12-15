// The ordered "intelligence" steps run after extraction. Filled in during
// Phase 4 (categorise, transfers, recurring, duplicates, reconcile).
// Each step: { name, status (what the statement shows while it runs), run({ importId, userId }) -> note }
const steps = [];
module.exports = { steps };
