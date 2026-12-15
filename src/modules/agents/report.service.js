const { FinancialReport } = require('../../models/FinancialReport');
const { AgentApproval } = require('../../models/AgentApproval');
const approvals = require('../statements/services/approval.service');
const ApiError = require('../../utils/ApiError');

// Saving or discarding an AI-proposed report. Only called from routes behind the
// user's login; no agent or MCP tool can reach these functions.

const decide = async (approvalId, userId, decision) => {
    const approval = await AgentApproval.findById(approvalId); // owner-scoped: someone else's id is "not found"
    if (!approval || approval.kind !== 'save_report') throw ApiError.notFound('Approval not found.');
    const draft = await FinancialReport.findById(approval.resourceId);
    if (!draft) throw ApiError.notFound('That draft report no longer exists. Please ask for the report again.');

    if (decision === 'reject') {
        if (approval.status !== 'pending') throw ApiError.conflict('This approval has already been used or was replaced.');
        await AgentApproval.updateOne({ _id: approval._id, status: 'pending' }, { $set: { status: 'cancelled' } });
        await FinancialReport.deleteOne({ _id: draft._id, status: 'pending_approval' });
        return { status: 'rejected' };
    }

    // Approve: must be exactly the draft that was shown (hash), not expired, not used.
    await approvals.consume({ approvalId, userId, kind: 'save_report', resourceId: draft._id, payload: { reportId: String(draft._id), content: draft.content } });
    const saved = await FinancialReport.findOneAndUpdate(
        { _id: draft._id, status: 'pending_approval' },
        { $set: { status: 'saved' }, $unset: { expiresAt: 1 } }, { returnDocument: 'after' });
    if (!saved) throw ApiError.conflict('The draft is no longer available. Please ask for the report again.');
    return { status: 'saved', report: { id: saved._id, title: saved.title, periodStart: saved.periodStart, periodEnd: saved.periodEnd } };
};

const list = async ({ page = 1, limit = 20 } = {}) => {
    const q = { status: 'saved' };
    const [total, items] = await Promise.all([
        FinancialReport.countDocuments(q),
        FinancialReport.find(q).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).select('title reportType periodStart periodEnd createdAt').lean(),
    ]);
    return { items, pagination: { total, page, limit, pages: Math.ceil(total / limit) } };
};

const get = async (id) => {
    const r = await FinancialReport.findById(id).lean();
    if (!r) throw ApiError.notFound('Report not found');
    return r;
};

const remove = async (id) => {
    const res = await FinancialReport.deleteOne({ _id: id });
    if (!res.deletedCount) throw ApiError.notFound('Report not found');
    return { deleted: true };
};

module.exports = { decide, list, get, remove };
