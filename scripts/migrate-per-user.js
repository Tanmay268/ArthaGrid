// One-off migration for ArthaGrid 2.0 (per-user data isolation, decisions.md #28).
//
//   node scripts/migrate-per-user.js
//
// What it does (safe to run more than once):
//   1. Drops the old UNIQUE index on budgets.category. Budgets used to be one
//      per category for the whole app; now it is one per category PER USER.
//   2. Builds the new (createdBy, category) unique index.
//   3. Checks that every transaction/budget already has an owner (createdBy).
//      It always did — the field was required — so no data is rewritten.
//
// Existing rows stay with the user who created them. Anyone who used to *see*
// another user's rows (the old shared ledger) will now see only their own.
require('dotenv').config();
const mongoose = require('mongoose');
const { Transaction } = require('../src/models/Transaction');
const { Budget } = require('../src/models/Budget');
const { runUnscoped } = require('../src/config/tenant');

const run = async () => {
    await mongoose.connect(process.env.MONGO_URI);

    await runUnscoped(async () => {
        const coll = mongoose.connection.collection('budgets');
        const indexes = await coll.indexes().catch(() => []);
        const old = indexes.find((i) => i.name === 'category_1' && i.unique);
        if (old) {
            await coll.dropIndex('category_1');
            console.log('Dropped old unique index budgets.category_1');
        } else {
            console.log('No old budgets.category_1 index — nothing to drop');
        }
        await Budget.syncIndexes();
        console.log('Budget indexes are up to date');

        const orphanTx = await Transaction.countDocuments({ createdBy: { $in: [null, undefined] } });
        const orphanBudgets = await Budget.countDocuments({ createdBy: { $in: [null, undefined] } });
        console.log(`Transactions without owner: ${orphanTx}, budgets without owner: ${orphanBudgets}`);
    });

    await mongoose.disconnect();
};

run().catch((err) => { console.error(err); process.exit(1); });
