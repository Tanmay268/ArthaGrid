const { AIConversation } = require('../models/AIConversation');
const { AgentExecution } = require('../models/AgentExecution');
const ApiError = require('../utils/ApiError');
const { handleChat } = require('../modules/agents/orchestrator');
const { aiStatus, getProvider } = require('../modules/ai/providers/provider.factory');
const reports = require('../modules/agents/report.service');
const { currentTenant } = require('../config/tenant');

const ctxOf = (req) => ({ userId: String(req.user._id), role: req.user.role, tenant: currentTenant() });

const status = async (req, res) => {
    const st = aiStatus();
    let quotaCooldown = false;
    if (st.enabled) { try { quotaCooldown = Boolean(getProvider().cooldown?.active()); } catch { /* provider not creatable */ } }
    res.json({ success: true, data: { aiEnabled: st.enabled, provider: st.provider || null, reason: st.enabled ? null : st.reason, quotaCooldown, fallback: 'Without AI, answers are built directly from your data.' } });
};

const chat = async (req, res) => {
    const data = await handleChat({ ctx: ctxOf(req), message: req.body.message, conversationId: req.body.conversationId, aiConsent: req.body.aiConsent });
    res.json({ success: true, data });
};

const listConversations = async (req, res) => {
    const { page, limit } = req.query;
    const [total, items] = await Promise.all([
        AIConversation.countDocuments({}),
        AIConversation.find({}).sort({ lastActivityAt: -1 }).skip((page - 1) * limit).limit(limit).select('title lastActivityAt createdAt').lean(),
    ]);
    res.json({ success: true, items, pagination: { total, page, limit, pages: Math.ceil(total / limit) } });
};
const getConversation = async (req, res) => {
    const c = await AIConversation.findById(req.params.conversationId).lean();
    if (!c) throw ApiError.notFound('Conversation not found');
    res.json({ success: true, data: c });
};
const deleteConversation = async (req, res) => {
    const c = await AIConversation.findById(req.params.conversationId);
    if (!c) throw ApiError.notFound('Conversation not found');
    await AgentExecution.deleteMany({ conversationId: c._id });
    await AIConversation.deleteOne({ _id: c._id });
    res.json({ success: true, data: { deleted: true } });
};
const getExecution = async (req, res) => {
    const e = await AgentExecution.findById(req.params.executionId).lean();
    if (!e) throw ApiError.notFound('Execution not found');
    res.json({ success: true, data: e });
};

const decideApproval = async (req, res) => res.json({ success: true, data: await reports.decide(req.params.approvalId, String(req.user._id), req.body.decision) });
const listReports = async (req, res) => res.json({ success: true, ...(await reports.list(req.query)) });
const getReport = async (req, res) => res.json({ success: true, data: await reports.get(req.params.reportId) });
const deleteReport = async (req, res) => res.json({ success: true, data: await reports.remove(req.params.reportId) });

module.exports = { status, chat, listConversations, getConversation, deleteConversation, getExecution, decideApproval, listReports, getReport, deleteReport };
