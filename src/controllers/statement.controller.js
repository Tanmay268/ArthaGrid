const service = require('../modules/statements/services/statement.service');
const review = require('../modules/statements/services/review.service');
const importService = require('../modules/statements/import/import.service');

const upload = async (req, res) => {
    const { statement, alreadyUploaded } = await service.createFromUpload(req.user, req.file, { aiConsent: req.body?.aiConsent === 'true' });
    res.status(202).json({
        success: true,
        message: 'Upload received. Processing has started.',
        data: { id: statement._id, status: statement.processingStatus, fileType: statement.fileType, originalFilename: statement.originalFilename },
        ...(alreadyUploaded ? { warning: 'You have uploaded this exact file before. Importing it again will not create duplicates.', alreadyUploaded } : {}),
    });
};
const list = async (req, res) => res.json({ success: true, ...(await service.list(req.query)) });
const getOne = async (req, res) => {
    const doc = await service.getOwned(req.params.statementId);
    const { stages, contentHash, ...rest } = doc.toObject();
    res.json({ success: true, data: { ...rest, stages } });
};
const status = async (req, res) => res.json({ success: true, data: await service.getStatus(req.params.statementId) });
const preview = async (req, res) => {
    const data = await service.getPreview(req.params.statementId, req.query);
    res.json({ success: true, data: { ...data, summary: (await review.getSummary(req.params.statementId)) } });
};
const editRow = async (req, res) => res.json({ success: true, data: await review.editRow(req.params.statementId, req.params.rowId, req.body) });
const selection = async (req, res) => res.json({ success: true, data: await review.setSelection(req.params.statementId, req.body) });
const reprocess = async (req, res) => res.status(202).json({ success: true, data: await review.reprocess(req.params.statementId, req.body) });
const importApproval = async (req, res) => res.json({ success: true, data: await importService.requestApproval(req.params.statementId, req.user) });
const confirmImport = async (req, res) => res.json({ success: true, data: await importService.confirmImport(req.params.statementId, req.user, req.body) });
const remove = async (req, res) => res.json({ success: true, data: await service.remove(req.params.statementId) });

module.exports = { upload, list, getOne, status, preview, remove, editRow, selection, reprocess, importApproval, confirmImport };
