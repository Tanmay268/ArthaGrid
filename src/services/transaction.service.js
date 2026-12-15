const { Transaction } = require('../models/Transaction');
const ApiError = require('../utils/ApiError');
const anomalyService = require('./anomaly.service');
const cache = require('../utils/cache');

// ─── CREATE ─────────────────────────────────────────────────────────────────

const createTransaction = async (data, userId) => {
  const transaction = await Transaction.create({ ...data, createdBy: userId });
  cache.clear();

  // Non-blocking anomaly hint — never rejects the write, just flags it for
  // the caller (see decisions.md / anomaly.service.js). Only expenses are
  // scored; an unusually large paycheck isn't a "concern" the same way.
  const unusual = transaction.type === 'expense'
    ? await anomalyService.scoreTransaction(transaction.category, transaction.amount, transaction._id)
    : { flagged: false, score: 0 };

  return { transaction, unusual };
};

// ─── RUNNING BALANCE ─────────────────────────────────────────────────────────

// Balance right after each transaction, over the whole ledger in chronological
// order (date, then _id as a stable tiebreak). Independent of the list's
// filters/sort, so a filtered view still shows the true balance at that point.
const getRunningBalances = async () => {
  const key = 'txn:running-balances';
  const hit = cache.get(key);
  if (hit) return hit;

  const all = await Transaction.find().select('type amount date').sort({ date: 1, _id: 1 }).lean();
  const balances = new Map();
  let running = 0;
  for (const t of all) {
    running += t.type === 'income' ? t.amount : -t.amount;
    balances.set(String(t._id), Math.round(running * 100) / 100);
  }
  cache.set(key, balances);
  return balances;
};

// ─── GET ALL (with filtering, sorting, pagination) ───────────────────────────

const getTransactions = async (filters) => {
  const {
    type, category, startDate, endDate,
    minAmount, maxAmount,
    page, limit, sortBy, sortOrder,
  } = filters;

  // Build filter object incrementally — only add keys that were provided
  const query = {};

  if (type)      query.type = type;
  if (category)  query.category = category;

  if (startDate || endDate) {
    query.date = {};
    if (startDate) query.date.$gte = new Date(startDate);
    if (endDate)   query.date.$lte = new Date(endDate);
  }

  if (minAmount || maxAmount) {
    query.amount = {};
    if (minAmount) query.amount.$gte = minAmount;
    if (maxAmount) query.amount.$lte = maxAmount;
  }

  const sort = { [sortBy]: sortOrder === 'asc' ? 1 : -1 };
  const skip = (page - 1) * limit;

  // Run count and data fetch in parallel — faster than sequential
  const [total, transactions, balances] = await Promise.all([
    // countDocuments doesn't go through the pre(/^find/) soft-delete hook,
    // so the filter has to be applied explicitly or deleted rows inflate `total`.
    Transaction.countDocuments({ ...query, isDeleted: { $ne: true } }),
    Transaction.find(query)
      .populate('createdBy', 'name email role')
      .sort(sort)
      .skip(skip)
      .limit(limit),
    getRunningBalances(),
  ]);

  return {
    transactions: transactions.map((t) => ({ ...t.toJSON(), balanceAfter: balances.get(String(t._id)) })),
    pagination: {
      total,
      page,
      limit,
      pages: Math.ceil(total / limit),
      hasNext: page < Math.ceil(total / limit),
      hasPrev: page > 1,
    },
  };
};

// ─── GET ONE ─────────────────────────────────────────────────────────────────

const getTransactionById = async (id) => {
  const transaction = await Transaction.findById(id)
    .populate('createdBy', 'name email role');

  if (!transaction) throw ApiError.notFound('Transaction not found');
  return transaction;
};

// ─── UPDATE ──────────────────────────────────────────────────────────────────

const updateTransaction = async (id, data, userId) => {
  const transaction = await Transaction.findByIdAndUpdate(
    id,
    { ...data, updatedBy: userId },
    {
      returnDocument: 'after', // return updated document, not original
      runValidators: true,     // run schema validators on update too
    }
  );

  if (!transaction) throw ApiError.notFound('Transaction not found');
  cache.clear();
  return transaction;
};

// ─── SOFT DELETE ─────────────────────────────────────────────────────────────

const deleteTransaction = async (id, userId) => {
  // findByIdAndUpdate bypasses the pre(/^find/) middleware, so we
  // use updateOne with $set to set isDeleted without triggering it
  const result = await Transaction.findByIdAndUpdate(
    id,
    // fingerprint is released so the same statement line can be imported again later
    { $set: { isDeleted: true, deletedAt: new Date(), deletedBy: userId }, $unset: { fingerprint: '' } },
    { returnDocument: 'after' }
  );

  if (!result) throw ApiError.notFound('Transaction not found');
  cache.clear();
  return { message: 'Transaction deleted successfully' };
};

module.exports = {
  createTransaction,
  getTransactions,
  getTransactionById,
  updateTransaction,
  deleteTransaction,
};
