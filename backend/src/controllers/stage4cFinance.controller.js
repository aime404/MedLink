const { AppError } = require('../middleware/error.middleware');
const stage4c = require('../services/stage4cFinance.service');
const { resolveReportFacilityScope, getUserRoleNames } = require('../services/reportScope.service');
const { logSensitiveReportEvent, extractRequestMeta } = require('../services/audit.service');

async function getCashFlow(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(
      req.user,
      ['finance.cash_flow.view', 'finance.reports.view', 'finance.approve'],
      req.query.facility_id
    );
    await logSensitiveReportEvent({
      userId: req.user.id,
      roles: getUserRoleNames(req.user),
      action: 'view',
      reportType: 'accounting_cash_flow',
      facilityScope: scope.effectiveFacilityIds || 'org_wide',
      filters: {
        date_from: req.query.date_from || null,
        date_to: req.query.date_to || null,
        compare_from: req.query.compare_from || null,
        compare_to: req.query.compare_to || null,
        facility_id: req.query.facility_id || null,
      },
      requestMeta: extractRequestMeta(req),
    });
    const data = await stage4c.getCashFlowStatement({
      dateFrom: req.query.date_from || null,
      dateTo: req.query.date_to || null,
      compareFrom: req.query.compare_from || null,
      compareTo: req.query.compare_to || null,
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
    });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function openBankReconciliation(req, res, next) {
  try {
    const b = req.body || {};
    const scope = resolveReportFacilityScope(req.user, ['finance.bank_recon.manage', 'finance.bank_recon.approve'], b.facility_id);
    const data = await stage4c.createOrOpenBankReconciliation({
      bankAccountId: Number(b.bank_account_id),
      periodFrom: b.period_from || null,
      statementDate: b.statement_date,
      statementOpeningBalance: b.statement_opening_balance ?? 0,
      statementClosingBalance: b.statement_closing_balance,
      facilityId: scope.effectiveFacilityId || (b.facility_id ? Number(b.facility_id) : null),
      notes: b.notes || null,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getBankReconciliationDetail(req, res, next) {
  try {
    const data = await stage4c.getBankReconciliationDetail(Number(req.params.id));
    if (data.facility_id) {
      resolveReportFacilityScope(req.user, ['finance.bank_recon.view', 'finance.bank_recon.manage', 'finance.bank_recon.approve'], data.facility_id);
    }
    await logSensitiveReportEvent({
      userId: req.user.id,
      roles: getUserRoleNames(req.user),
      action: 'view',
      reportType: 'bank_reconciliation_detail',
      facilityScope: data.facility_id ? [data.facility_id] : 'org_wide',
      filters: { reconciliation_id: Number(req.params.id) },
      requestMeta: extractRequestMeta(req),
    });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function importBankStatementLines(req, res, next) {
  try {
    const data = await stage4c.importBankStatementLines({
      reconciliationId: Number(req.params.id),
      lines: req.body?.lines || [],
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function suggestBankMatches(req, res, next) {
  try {
    const data = await stage4c.suggestBankMatches(Number(req.params.id));
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function matchBankStatementLine(req, res, next) {
  try {
    const b = req.body || {};
    const data = await stage4c.matchBankStatementLine({
      reconciliationId: Number(req.params.id),
      statementLineId: Number(b.statement_line_id),
      journalEntryId: Number(b.journal_entry_id),
      matchType: b.match_type || 'manual',
      notes: b.notes || null,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function requestBankAdjustment(req, res, next) {
  try {
    const b = req.body || {};
    const data = await stage4c.requestBankAdjustment({
      reconciliationId: Number(req.params.id),
      statementLineId: b.statement_line_id ? Number(b.statement_line_id) : null,
      adjustmentType: b.adjustment_type,
      glAccountId: Number(b.gl_account_id),
      amount: b.amount,
      direction: b.direction,
      reason: b.reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function approveBankAdjustment(req, res, next) {
  try {
    const data = await stage4c.approveBankAdjustment({
      adjustmentId: Number(req.params.adjustmentId),
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function completeBankReconciliation(req, res, next) {
  try {
    const data = await stage4c.completeBankReconciliation({
      reconciliationId: Number(req.params.id),
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function listSettlementReconciliations(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(
      req.user,
      ['finance.bank_recon.view', 'finance.settlement_recon.manage', 'finance.settlement_recon.approve', 'finance.reports.view'],
      req.query.facility_id
    );
    const data = await stage4c.listSettlementReconciliations({
      channelType: req.query.channel_type || null,
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
    });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function createSettlementReconciliation(req, res, next) {
  try {
    const b = req.body || {};
    const scope = resolveReportFacilityScope(req.user, ['finance.settlement_recon.manage', 'finance.settlement_recon.approve'], b.facility_id);
    const data = await stage4c.createSettlementReconciliation({
      channelType: b.channel_type,
      providerName: b.provider_name,
      insurerId: b.insurer_id ? Number(b.insurer_id) : null,
      facilityId: scope.effectiveFacilityId || (b.facility_id ? Number(b.facility_id) : null),
      periodFrom: b.period_from,
      periodTo: b.period_to,
      notes: b.notes || null,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getSettlementReconciliationDetail(req, res, next) {
  try {
    const data = await stage4c.getSettlementReconciliationDetail(Number(req.params.id));
    if (data.facility_id) {
      resolveReportFacilityScope(req.user, ['finance.bank_recon.view', 'finance.settlement_recon.manage', 'finance.settlement_recon.approve'], data.facility_id);
    }
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function importSettlementLines(req, res, next) {
  try {
    const data = await stage4c.importSettlementLines({
      reconciliationId: Number(req.params.id),
      lines: req.body?.lines || [],
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function matchSettlementLine(req, res, next) {
  try {
    const b = req.body || {};
    const data = await stage4c.matchSettlementLine({
      reconciliationId: Number(req.params.id),
      lineId: Number(b.line_id),
      paymentId: b.payment_id ? Number(b.payment_id) : null,
      claimId: b.claim_id ? Number(b.claim_id) : null,
      adjustmentReason: b.adjustment_reason || null,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function approveSettlementReconciliation(req, res, next) {
  try {
    const data = await stage4c.approveSettlementReconciliation({
      reconciliationId: Number(req.params.id),
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function listFinancialNotes(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['finance.notes.view', 'finance.reports.view'], req.query.facility_id);
    await logSensitiveReportEvent({
      userId: req.user.id,
      roles: getUserRoleNames(req.user),
      action: 'view',
      reportType: 'financial_statement_notes',
      facilityScope: scope.effectiveFacilityIds || 'org_wide',
      filters: { period_from: req.query.period_from || null, period_to: req.query.period_to || null, facility_id: req.query.facility_id || null },
      requestMeta: extractRequestMeta(req),
    });
    const data = await stage4c.listFinancialNotes({
      periodFrom: req.query.period_from || null,
      periodTo: req.query.period_to || null,
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
    });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function upsertFinancialNote(req, res, next) {
  try {
    const b = req.body || {};
    const scope = resolveReportFacilityScope(req.user, ['finance.notes.edit'], b.facility_id);
    const data = await stage4c.upsertFinancialNote({
      noteCategory: b.note_category,
      title: b.title || null,
      narrative: b.narrative || '',
      facilityId: scope.effectiveFacilityId || (b.facility_id ? Number(b.facility_id) : null),
      facilityIds: scope.effectiveFacilityIds,
      periodFrom: b.period_from || null,
      periodTo: b.period_to || null,
      changeReason: b.change_reason || null,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function approveFinancialNote(req, res, next) {
  try {
    const data = await stage4c.approveFinancialNote({
      noteId: Number(req.params.id),
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getFinancialNoteVersions(req, res, next) {
  try {
    const data = await stage4c.getFinancialNoteVersions(Number(req.params.id));
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function listAccountingPeriods(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['finance.periods.manage', 'finance.periods.close', 'finance.reports.view', 'finance.cash_flow.view'], req.query.facility_id);
    const data = await stage4c.listAccountingPeriods({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
    });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function createAccountingPeriod(req, res, next) {
  try {
    const b = req.body || {};
    const scope = resolveReportFacilityScope(req.user, ['finance.periods.manage', 'finance.periods.close'], b.facility_id);
    const data = await stage4c.createAccountingPeriod({
      periodCode: b.period_code,
      periodName: b.period_name,
      facilityId: scope.effectiveFacilityId || (b.facility_id ? Number(b.facility_id) : null),
      startDate: b.start_date,
      endDate: b.end_date,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function runPreCloseValidation(req, res, next) {
  try {
    const data = await stage4c.runPreCloseValidation(Number(req.params.id), {
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function closeAccountingPeriod(req, res, next) {
  try {
    const data = await stage4c.closeAccountingPeriod(Number(req.params.id), {
      closeNotes: req.body?.close_notes || null,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function requestPeriodReopen(req, res, next) {
  try {
    const data = await stage4c.requestPeriodReopen(Number(req.params.id), {
      reason: req.body?.reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function approvePeriodReopen(req, res, next) {
  try {
    const data = await stage4c.approvePeriodReopen(Number(req.params.id), {
      reason: req.body?.reason || null,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getPeriodEvents(req, res, next) {
  try {
    const data = await stage4c.getPeriodEvents(Number(req.params.id));
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  getCashFlow,
  openBankReconciliation,
  getBankReconciliationDetail,
  importBankStatementLines,
  suggestBankMatches,
  matchBankStatementLine,
  requestBankAdjustment,
  approveBankAdjustment,
  completeBankReconciliation,
  listSettlementReconciliations,
  createSettlementReconciliation,
  getSettlementReconciliationDetail,
  importSettlementLines,
  matchSettlementLine,
  approveSettlementReconciliation,
  listFinancialNotes,
  upsertFinancialNote,
  approveFinancialNote,
  getFinancialNoteVersions,
  listAccountingPeriods,
  createAccountingPeriod,
  runPreCloseValidation,
  closeAccountingPeriod,
  requestPeriodReopen,
  approvePeriodReopen,
  getPeriodEvents,
};
