const crypto = require('crypto');
const { AgentApproval } = require('../../../models/AgentApproval');
const ApiError = require('../../../utils/ApiError');

const TTL_MS = () => (Number(process.env.APPROVAL_TTL_MINUTES) || 15) * 60_000;

const hashOf = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

const create = async ({ userId, kind, resourceId, payload, summary }) => {
    // A newer approval replaces any older pending one for the same resource.
    await AgentApproval.updateMany({ userId, kind, resourceId, status: 'pending' }, { $set: { status: 'cancelled' } });
    return AgentApproval.create({ userId, kind, resourceId, payloadHash: hashOf(payload), summary, expiresAt: new Date(Date.now() + TTL_MS()) });
};

// Validates and CONSUMES an approval. The status flip is one atomic database
// operation, so two simultaneous requests can never both succeed.
const consume = async ({ approvalId, userId, kind, resourceId, payload }) => {
    const found = await AgentApproval.findById(approvalId); // owner-scoped: someone else's id is simply "not found"
    if (!found || found.kind !== kind || String(found.resourceId) !== String(resourceId)) throw ApiError.notFound('Approval not found. Please review the import again.');
    if (found.status !== 'pending') throw ApiError.conflict('This approval has already been used or was replaced. Please review the import again.');
    if (found.expiresAt.getTime() < Date.now()) throw new ApiError(410, 'This approval has expired. Please review the import again.');
    if (found.payloadHash !== hashOf(payload)) throw ApiError.conflict('The selected transactions changed after you reviewed them. Please review the import again.');

    const claimed = await AgentApproval.findOneAndUpdate(
        { _id: found._id, status: 'pending' }, { $set: { status: 'used', usedAt: new Date() } }, { returnDocument: 'after' });
    if (!claimed) throw ApiError.conflict('This approval has already been used.');
    return claimed;
};

module.exports = { create, consume, hashOf };
