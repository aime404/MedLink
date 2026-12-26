const accountingService = require('../services/accounting.service');
const paymentGateService = require('../services/paymentGate.service');
const tariffImportService = require('../services/tariffImport.service');
const billingService = require('../services/billing.service');
const financeOpsService = require('../services/financeOps.service');
const { withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { extractRequestMeta, logSensitiveReportEvent } = require('../services/audit.service');
const { resolveReportFacilityScope, getUserRoleNames } = require('../services/reportScope.service');

function parsePositiveInt(val) {
  const num = Number(val);
  return Number.isInteger(num) && num > 0 ? num : null;
}

// ---------------------------------------------------------------------------
// Chart of Accounts & Journal Entries
// ---------------------------------------------------------------------------

async function listChartOfAccounts(req, res, next) {
  try {
    const activeOnly = req.query.active_only === 'true' || req.query.active_only === '1';
    const data = await accountingService.listChartOfAccounts({ activeOnly });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function createAccount(req, res, next) {
  try {
    const data = await accountingService.createAccount({
      accountCode: req.body?.account_code,
      accountName: req.body?.account_name,
      accountType: req.body?.account_type,
      normalBalance: req.body?.normal_balance,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, message: 'Account created.', data });
  } catch (err) {
    return next(err);
  }
}

async function listJournalEntries(req, res, next) {
  try {
    const result = await accountingService.listJournalEntries({
      sourceType: req.query.source_type || null,
      status: req.query.status || null,
      dateFrom: req.query.date_from || null,
      dateTo: req.query.date_to || null,
      page: req.query.page,
      limit: req.query.limit,
    });
    return res.status(200).json({ success: true, ...result });
  } catch (err) {
    return next(err);
  }
}

async function getJournalEntryDetail(req, res, next) {
  try {
    const entryId = parsePositiveInt(req.params.id);
    if (!entryId) throw new AppError(400, 'Invalid journal entry ID.', 'VALIDATION_ERROR');
    const data = await accountingService.getJournalEntryDetail(entryId);
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function createManualJournalEntry(req, res, next) {
  try {
    const data = await accountingService.createManualJournalEntry({
      entryDate: req.body?.entry_date,
      description: req.body?.description,
      lines: req.body?.lines,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, message: 'Journal entry posted.', data });
  } catch (err) {
    return next(err);
  }
}

async function reverseJournalEntry(req, res, next) {
  try {
    const entryId = parsePositiveInt(req.params.id);
    if (!entryId) throw new AppError(400, 'Invalid journal entry ID.', 'VALIDATION_ERROR');
    const data = await accountingService.reverseJournalEntry({
      entryId,
      reason: req.body?.reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, message: 'Journal entry reversed.', data });
  } catch (err) {
    return next(err);
  }
}

// ---------------------------------------------------------------------------
// Financial Statements & AR / AP Aging
// ---------------------------------------------------------------------------

async function getTrialBalance(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(
      req.user,
      ['finance.reports.view', 'finance.invoices.view', 'finance.approve'],
      req.query.facility_id
    );
    await logSensitiveReportEvent({
      userId: req.user.id,
      roles: getUserRoleNames(req.user),
      action: 'view',
      reportType: 'accounting_trial_balance',
      facilityScope: scope.effectiveFacilityIds || 'org_wide',
      filters: { date_from: req.query.date_from || null, date_to: req.query.date_to || null, facility_id: req.query.facility_id || null },
      requestMeta: extractRequestMeta(req),
    });
    const data = await accountingService.getTrialBalance({
      dateFrom: req.query.date_from || null,
      dateTo: req.query.date_to || null,
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getIncomeStatement(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(
      req.user,
      ['finance.reports.view', 'finance.invoices.view', 'finance.approve'],
      req.query.facility_id
    );
    await logSensitiveReportEvent({
      userId: req.user.id,
      roles: getUserRoleNames(req.user),
      action: 'view',
      reportType: 'accounting_income_statement',
      facilityScope: scope.effectiveFacilityIds || 'org_wide',
      filters: { date_from: req.query.date_from || null, date_to: req.query.date_to || null, facility_id: req.query.facility_id || null },
      requestMeta: extractRequestMeta(req),
    });
    const data = await accountingService.getIncomeStatement({
      dateFrom: req.query.date_from || null,
      dateTo: req.query.date_to || null,
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getBalanceSheet(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(
      req.user,
      ['finance.reports.view', 'finance.invoices.view', 'finance.approve'],
      req.query.facility_id
    );
    await logSensitiveReportEvent({
      userId: req.user.id,
      roles: getUserRoleNames(req.user),
      action: 'view',
      reportType: 'accounting_balance_sheet',
      facilityScope: scope.effectiveFacilityIds || 'org_wide',
      filters: { as_of: req.query.as_of || null, facility_id: req.query.facility_id || null },
      requestMeta: extractRequestMeta(req),
    });
    const data = await accountingService.getBalanceSheet({
      asOf: req.query.as_of || null,
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getArApAgingReport(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(
      req.user,
      ['finance.patient_ar.view', 'finance.invoices.view', 'finance.approve'],
      req.query.facility_id
    );
    await logSensitiveReportEvent({
      userId: req.user.id,
      roles: getUserRoleNames(req.user),
      action: 'view',
      reportType: 'accounting_ar_ap_aging',
      facilityScope: scope.effectiveFacilityIds || 'org_wide',
      filters: { facility_id: req.query.facility_id || null },
      requestMeta: extractRequestMeta(req),
    });
    const data = await accountingService.getArApAgingReport({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getGlOperationalReconciliation(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(
      req.user,
      ['finance.reports.view', 'finance.invoices.view', 'finance.approve'],
      req.query.facility_id
    );
    await logSensitiveReportEvent({
      userId: req.user.id,
      roles: getUserRoleNames(req.user),
      action: 'view',
      reportType: 'accounting_gl_reconciliation',
      facilityScope: scope.effectiveFacilityIds || 'org_wide',
      filters: { facility_id: req.query.facility_id || null },
      requestMeta: extractRequestMeta(req),
    });
    const data = await accountingService.getGlOperationalReconciliation({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

// ---------------------------------------------------------------------------
// Expenses & Other Income
// ---------------------------------------------------------------------------

async function listExpenses(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(
      req.user,
      ['finance.expenses.manage', 'finance.approve', 'finance.invoices.view', 'finance.reports.view'],
      req.query.facility_id
    );
    const data = await accountingService.listExpenses({
      status: req.query.status || null,
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function createExpense(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(
      req.user,
      ['finance.expenses.manage', 'finance.approve'],
      req.body?.facility_id
    );
    const expenseAccountId = parsePositiveInt(req.body?.expense_account_id);
    const paymentAccountId = parsePositiveInt(req.body?.payment_account_id);
    if (!expenseAccountId || !paymentAccountId) {
      throw new AppError(400, 'Valid expense_account_id and payment_account_id are required.', 'VALIDATION_ERROR');
    }
    const data = await accountingService.createExpense({
      expenseDate: req.body?.expense_date,
      category: req.body?.category,
      expenseAccountId,
      paymentAccountId,
      vendorName: req.body?.vendor_name,
      description: req.body?.description,
      amount: req.body?.amount,
      paymentMethod: req.body?.payment_method || 'bank',
      referenceNo: req.body?.reference_no,
      facilityId: scope.effectiveFacilityId || (req.body?.facility_id ? Number(req.body.facility_id) : null),
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, message: 'Expense submitted for approval.', data });
  } catch (err) {
    return next(err);
  }
}

async function approveExpense(req, res, next) {
  try {
    const expenseId = parsePositiveInt(req.params.id);
    if (!expenseId) throw new AppError(400, 'Invalid expense ID.', 'VALIDATION_ERROR');
    const data = await accountingService.approveExpense({
      expenseId,
      decisionReason: req.body?.decision_reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'Expense approved.', data });
  } catch (err) {
    return next(err);
  }
}

async function rejectExpense(req, res, next) {
  try {
    const expenseId = parsePositiveInt(req.params.id);
    if (!expenseId) throw new AppError(400, 'Invalid expense ID.', 'VALIDATION_ERROR');
    const data = await accountingService.rejectExpense({
      expenseId,
      decisionReason: req.body?.decision_reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'Expense rejected.', data });
  } catch (err) {
    return next(err);
  }
}

async function payExpense(req, res, next) {
  try {
    const expenseId = parsePositiveInt(req.params.id);
    if (!expenseId) throw new AppError(400, 'Invalid expense ID.', 'VALIDATION_ERROR');
    const data = await accountingService.payExpense({
      expenseId,
      referenceNo: req.body?.reference_no,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'Expense paid and posted to General Ledger.', data });
  } catch (err) {
    return next(err);
  }
}

async function listOtherIncome(req, res, next) {
  try {
    const data = await accountingService.listOtherIncome();
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function recordOtherIncome(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(
      req.user,
      ['finance.expenses.manage', 'finance.payments.collect', 'finance.approve'],
      req.body?.facility_id
    );
    const revenueAccountId = parsePositiveInt(req.body?.revenue_account_id);
    const depositAccountId = parsePositiveInt(req.body?.deposit_account_id);
    if (!revenueAccountId || !depositAccountId) {
      throw new AppError(400, 'Valid revenue_account_id and deposit_account_id are required.', 'VALIDATION_ERROR');
    }
    const data = await accountingService.recordOtherIncome({
      incomeDate: req.body?.income_date,
      category: req.body?.category,
      revenueAccountId,
      depositAccountId,
      payerName: req.body?.payer_name,
      description: req.body?.description,
      amount: req.body?.amount,
      method: req.body?.method || 'bank',
      referenceNo: req.body?.reference_no,
      facilityId: scope.effectiveFacilityId || (req.body?.facility_id ? Number(req.body.facility_id) : null),
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, message: 'Other income recorded and posted to GL.', data });
  } catch (err) {
    return next(err);
  }
}

// ---------------------------------------------------------------------------
// Accounts Payable (Vendors, Bills, Payments)
// ---------------------------------------------------------------------------

async function listVendors(req, res, next) {
  try {
    const data = await accountingService.listVendors();
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function createVendor(req, res, next) {
  try {
    const data = await accountingService.createVendor({
      vendorCode: req.body?.vendor_code,
      name: req.body?.name,
      phone: req.body?.phone,
      email: req.body?.email,
      taxId: req.body?.tax_id,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, message: 'Vendor created.', data });
  } catch (err) {
    return next(err);
  }
}

async function listApBills(req, res, next) {
  try {
    const data = await accountingService.listApBills({ status: req.query.status || null });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function createApBill(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(
      req.user,
      ['finance.expenses.manage'],
      req.body?.facility_id
    );
    const vendorId = parsePositiveInt(req.body?.vendor_id);
    const expenseAccountId = parsePositiveInt(req.body?.expense_account_id);
    if (!vendorId || !expenseAccountId) {
      throw new AppError(400, 'Valid vendor_id and expense_account_id are required.', 'VALIDATION_ERROR');
    }
    const data = await accountingService.createApBill({
      vendorId,
      billDate: req.body?.bill_date,
      dueDate: req.body?.due_date,
      expenseAccountId,
      description: req.body?.description,
      totalAmount: req.body?.total_amount,
      facilityId: scope.effectiveFacilityId || (req.body?.facility_id ? Number(req.body.facility_id) : null),
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, message: 'AP bill created and pending approval.', data });
  } catch (err) {
    return next(err);
  }
}

async function approveApBill(req, res, next) {
  try {
    const billId = parsePositiveInt(req.params.id);
    if (!billId) throw new AppError(400, 'Invalid bill ID.', 'VALIDATION_ERROR');
    const data = await accountingService.approveApBill({
      billId,
      decisionReason: req.body?.decision_reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'AP bill approved and posted to GL.', data });
  } catch (err) {
    return next(err);
  }
}

async function payApBill(req, res, next) {
  try {
    const billId = parsePositiveInt(req.params.id);
    if (!billId) throw new AppError(400, 'Invalid bill ID.', 'VALIDATION_ERROR');
    const bankAccountId = req.body?.bank_account_id ? parsePositiveInt(req.body.bank_account_id) : null;
    const data = await accountingService.payApBill({
      billId,
      amount: req.body?.amount,
      method: req.body?.method || 'bank',
      bankAccountId,
      paymentDate: req.body?.payment_date,
      referenceNo: req.body?.reference_no,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'AP bill payment recorded.', data });
  } catch (err) {
    return next(err);
  }
}

// ---------------------------------------------------------------------------
// Bank Accounts & Reconciliation
// ---------------------------------------------------------------------------

async function listBankAccounts(req, res, next) {
  try {
    const data = await accountingService.listBankAccounts();
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function createBankAccount(req, res, next) {
  try {
    const glAccountId = parsePositiveInt(req.body?.gl_account_id);
    if (!glAccountId) throw new AppError(400, 'Valid gl_account_id is required.', 'VALIDATION_ERROR');
    const data = await accountingService.createBankAccount({
      accountCode: req.body?.account_code,
      bankName: req.body?.bank_name,
      accountNumber: req.body?.account_number,
      glAccountId,
      currency: req.body?.currency || 'RWF',
      openingBalance: req.body?.opening_balance ?? 0,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, message: 'Bank account created.', data });
  } catch (err) {
    return next(err);
  }
}

async function listBankReconciliations(req, res, next) {
  try {
    const data = await accountingService.listBankReconciliations();
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function recordBankReconciliation(req, res, next) {
  try {
    const bankAccountId = parsePositiveInt(req.body?.bank_account_id);
    if (!bankAccountId) throw new AppError(400, 'Valid bank_account_id is required.', 'VALIDATION_ERROR');
    const data = await accountingService.recordBankReconciliation({
      bankAccountId,
      statementDate: req.body?.statement_date,
      statementClosingBalance: req.body?.statement_closing_balance,
      notes: req.body?.notes,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, message: 'Bank reconciliation recorded.', data });
  } catch (err) {
    return next(err);
  }
}

async function approveBankReconciliation(req, res, next) {
  try {
    const reconciliationId = parsePositiveInt(req.params.id);
    if (!reconciliationId) throw new AppError(400, 'Invalid reconciliation ID.', 'VALIDATION_ERROR');
    const data = await accountingService.approveBankReconciliation({
      reconciliationId,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'Bank reconciliation approved.', data });
  } catch (err) {
    return next(err);
  }
}

// ---------------------------------------------------------------------------
// Tariff Change Requests (Director of Finance Approval)
// ---------------------------------------------------------------------------

async function listTariffChangeRequests(req, res, next) {
  try {
    const data = await accountingService.listTariffChangeRequests({ status: req.query.status || null });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function createTariffChangeRequest(req, res, next) {
  try {
    const serviceId = parsePositiveInt(req.body?.service_id);
    const tariffGroupId = parsePositiveInt(req.body?.tariff_group_id);
    if (!serviceId || !tariffGroupId) {
      throw new AppError(400, 'Valid service_id and tariff_group_id are required.', 'VALIDATION_ERROR');
    }
    const data = await accountingService.createTariffChangeRequest({
      serviceId,
      tariffGroupId,
      proposedPriceLevel1: req.body?.proposed_price_level1,
      proposedPriceLevel2: req.body?.proposed_price_level2,
      proposedPriceLevel3: req.body?.proposed_price_level3,
      reason: req.body?.reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, message: 'Tariff change request submitted for Director of Finance approval.', data });
  } catch (err) {
    return next(err);
  }
}

async function approveTariffChangeRequest(req, res, next) {
  try {
    const requestId = parsePositiveInt(req.params.id);
    if (!requestId) throw new AppError(400, 'Invalid tariff change request ID.', 'VALIDATION_ERROR');
    const data = await accountingService.approveTariffChangeRequest({
      requestId,
      decisionReason: req.body?.decision_reason,
      totpCode: req.body?.totp_code,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'Tariff change approved and applied.', data });
  } catch (err) {
    return next(err);
  }
}

async function rejectTariffChangeRequest(req, res, next) {
  try {
    const requestId = parsePositiveInt(req.params.id);
    if (!requestId) throw new AppError(400, 'Invalid tariff change request ID.', 'VALIDATION_ERROR');
    const data = await accountingService.rejectTariffChangeRequest({
      requestId,
      decisionReason: req.body?.decision_reason,
      totpCode: req.body?.totp_code,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'Tariff change request rejected.', data });
  } catch (err) {
    return next(err);
  }
}

function redactGateForClinicalView(gate) {
  if (!gate) return null;
  const clinical_status = paymentGateService.mapGateToClinicalStatus(gate);
  return {
    cleared: Boolean(gate.cleared),
    status: gate.status,
    clinical_status,
    visit_id: gate.visit_id,
    patient_id: gate.patient_id,
    service_id: gate.service_id ?? null,
    drug_id: gate.drug_id ?? null,
    id: gate.id ?? undefined,
    order_id: gate.order_id ?? undefined,
    prescription_id: gate.prescription_id ?? undefined,
    service_type: gate.service_type ?? undefined,
    label: gate.label ?? gate.service_name ?? gate.drug_name ?? undefined,
    service_name: gate.service_name ?? undefined,
    drug_name: gate.drug_name ?? undefined,
    payment_gate_status: gate.payment_gate_status ?? gate.status,
    emergency_reason: gate.emergency_reason ?? null,
    block_reason: gate.cleared ? null : clinical_status.message,
  };
}

async function getVisitPaymentGateSummary(req, res, next) {
  try {
    const visitId = parsePositiveInt(req.params.visitId);
    if (!visitId) throw new AppError(400, 'Invalid visit ID.', 'VALIDATION_ERROR');
    const data = await paymentGateService.getVisitPaymentGateSummary(visitId);
    const perms = new Set(req.user?.permissions || []);
    const hasFinanceView =
      perms.has('finance.invoices.view') ||
      perms.has('finance.payments.collect') ||
      perms.has('billing.manage') ||
      perms.has('finance.approve');

    if (hasFinanceView) {
      if (data.consultation_gate) {
        data.consultation_gate.clinical_status = paymentGateService.mapGateToClinicalStatus(data.consultation_gate);
      }
      data.service_orders = (data.service_orders || []).map((g) => ({
        ...g,
        clinical_status: paymentGateService.mapGateToClinicalStatus(g),
      }));
      data.prescriptions = (data.prescriptions || []).map((g) => ({
        ...g,
        clinical_status: paymentGateService.mapGateToClinicalStatus(g),
      }));
      return res.status(200).json({ success: true, data });
    }

    const redacted = {
      visit: data.visit,
      consultation_gate: redactGateForClinicalView(data.consultation_gate),
      service_orders: (data.service_orders || []).map(redactGateForClinicalView),
      prescriptions: (data.prescriptions || []).map(redactGateForClinicalView),
    };
    return res.status(200).json({ success: true, data: redacted });
  } catch (err) {
    return next(err);
  }
}

async function authorizeEmergencyException(req, res, next) {
  try {
    const visitId = parsePositiveInt(req.params.visitId);
    if (!visitId) throw new AppError(400, 'Invalid visit ID.', 'VALIDATION_ERROR');
    const serviceOrderId = req.body?.service_order_id ? parsePositiveInt(req.body.service_order_id) : null;
    const prescriptionId = req.body?.prescription_id ? parsePositiveInt(req.body.prescription_id) : null;
    const data = await paymentGateService.authorizeEmergencyException({
      visitId,
      serviceOrderId,
      prescriptionId,
      reason: req.body?.reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'Emergency clinical exception authorized.', data });
  } catch (err) {
    return next(err);
  }
}

async function listEmergencyExceptionFollowups(req, res, next) {
  try {
    const data = await paymentGateService.listEmergencyExceptionFollowups();
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function resolveEmergencyExceptionFollowup(req, res, next) {
  try {
    const visitId = parsePositiveInt(req.params.visitId);
    if (!visitId) throw new AppError(400, 'Invalid visit ID.', 'VALIDATION_ERROR');
    const data = await paymentGateService.resolveEmergencyExceptionFollowup({
      visitId,
      followupStatus: req.body?.followup_status,
      resolutionNotes: req.body?.resolution_notes,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'Emergency financial follow-up updated.', data });
  } catch (err) {
    return next(err);
  }
}

async function syncVisitPaymentGates(req, res, next) {
  try {
    const visitId = parsePositiveInt(req.params.visitId);
    if (!visitId) throw new AppError(400, 'Invalid visit ID.', 'VALIDATION_ERROR');
    const status = await withTransaction((conn) =>
      paymentGateService.syncVisitPaymentGatesTx(conn, visitId, req.user.id)
    );
    return res.status(200).json({ success: true, data: { visit_id: visitId, payment_gate_status: status } });
  } catch (err) {
    return next(err);
  }
}

async function listTariffImports(req, res, next) {
  try {
    const data = await tariffImportService.listTariffImports();
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function listPendingPayments(req, res, next) {
  try {
    const data = await billingService.listPendingPayments({
      approvalStatus: req.query?.approval_status || 'pending_approval',
      cashResolutionStatus: req.query?.cash_resolution_status || null,
      cashierId: req.query?.cashier_id ? parsePositiveInt(req.query.cashier_id) : null,
      from: req.query?.from || null,
      to: req.query?.to || null,
      page: req.query?.page ? Number(req.query.page) : 1,
      limit: req.query?.limit ? Number(req.query.limit) : 25,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function approvePayment(req, res, next) {
  try {
    const paymentId = parsePositiveInt(req.params.id);
    if (!paymentId) throw new AppError(400, 'Invalid payment ID.', 'VALIDATION_ERROR');
    const data = await billingService.approvePayment({
      paymentId,
      notes: req.body?.notes || null,
      actorId: req.user.id,
      actorRoles: (req.user.roles || []).map((r) => r.name || r),
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'Payment verified and approved.', data });
  } catch (err) {
    return next(err);
  }
}

async function rejectPayment(req, res, next) {
  try {
    const paymentId = parsePositiveInt(req.params.id);
    if (!paymentId) throw new AppError(400, 'Invalid payment ID.', 'VALIDATION_ERROR');
    const data = await billingService.rejectPayment({
      paymentId,
      reason: req.body?.reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'Payment rejected.', data });
  } catch (err) {
    return next(err);
  }
}

async function resolveRejectedPaymentCash(req, res, next) {
  try {
    const paymentId = parsePositiveInt(req.params.id);
    if (!paymentId) throw new AppError(400, 'Invalid payment ID.', 'VALIDATION_ERROR');
    const data = await billingService.resolveRejectedPaymentCash({
      paymentId,
      resolution: req.body?.resolution,
      notes: req.body?.notes,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'Rejected payment resolution recorded.', data });
  } catch (err) {
    return next(err);
  }
}

async function approveDeposit(req, res, next) {
  try {
    const depositId = parsePositiveInt(req.params.id);
    if (!depositId) throw new AppError(400, 'Invalid deposit ID.', 'VALIDATION_ERROR');
    const deposit = await financeOpsService.approvePatientDeposit({
      depositId,
      notes: req.body?.notes || null,
      actorId: req.user.id,
      actorRoles: (req.user.roles || []).map((r) => r.name || r),
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'Patient deposit approved.', data: { deposit } });
  } catch (err) {
    return next(err);
  }
}

async function rejectDeposit(req, res, next) {
  try {
    const depositId = parsePositiveInt(req.params.id);
    if (!depositId) throw new AppError(400, 'Invalid deposit ID.', 'VALIDATION_ERROR');
    const deposit = await financeOpsService.rejectPatientDeposit({
      depositId,
      reason: req.body?.reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'Patient deposit rejected.', data: { deposit } });
  } catch (err) {
    return next(err);
  }
}

async function listPaymentArrangements(req, res, next) {
  try {
    const arrangements = await billingService.listPaymentArrangements({
      patientId: req.query?.patient_id ? parsePositiveInt(req.query.patient_id) : null,
      invoiceId: req.query?.invoice_id ? parsePositiveInt(req.query.invoice_id) : null,
      status: req.query?.status || null,
    });
    return res.status(200).json({ success: true, data: { arrangements } });
  } catch (err) {
    return next(err);
  }
}

async function requestPaymentArrangement(req, res, next) {
  try {
    const body = req.body || {};
    const patientId = parsePositiveInt(body.patient_id);
    if (!patientId) throw new AppError(400, 'patient_id is required.', 'VALIDATION_ERROR');
    const arrangement = await billingService.requestPaymentArrangement({
      patientId,
      visitId: body.visit_id ? parsePositiveInt(body.visit_id) : null,
      admissionId: body.admission_id ? parsePositiveInt(body.admission_id) : null,
      invoiceId: body.invoice_id ? parsePositiveInt(body.invoice_id) : null,
      arrangementType: body.arrangement_type,
      scopeType: body.scope_type || 'invoice',
      maxArrangementAmount: body.max_arrangement_amount,
      minimumUpfrontPercent: body.minimum_upfront_percent ?? 0,
      minimumUpfrontAmount: body.minimum_upfront_amount ?? 0,
      allowAllServices: Boolean(body.allow_all_services),
      allowedServiceCategories: body.allowed_service_categories || null,
      isDischargeScope: Boolean(body.is_discharge_scope),
      reason: body.reason,
      conditionsNotes: body.conditions_notes || null,
      validUntil: body.valid_until || null,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data: { arrangement } });
  } catch (err) {
    return next(err);
  }
}

async function approvePaymentArrangement(req, res, next) {
  try {
    const arrangementId = parsePositiveInt(req.params.id);
    if (!arrangementId) throw new AppError(400, 'Invalid arrangement ID.', 'VALIDATION_ERROR');
    const arrangement = await billingService.approvePaymentArrangement({
      arrangementId,
      notes: req.body?.notes || null,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data: { arrangement } });
  } catch (err) {
    return next(err);
  }
}

async function rejectPaymentArrangement(req, res, next) {
  try {
    const arrangementId = parsePositiveInt(req.params.id);
    if (!arrangementId) throw new AppError(400, 'Invalid arrangement ID.', 'VALIDATION_ERROR');
    const arrangement = await billingService.rejectPaymentArrangement({
      arrangementId,
      reason: req.body?.reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data: { arrangement } });
  } catch (err) {
    return next(err);
  }
}

async function revokePaymentArrangement(req, res, next) {
  try {
    const arrangementId = parsePositiveInt(req.params.id);
    if (!arrangementId) throw new AppError(400, 'Invalid arrangement ID.', 'VALIDATION_ERROR');
    const arrangement = await billingService.revokePaymentArrangement({
      arrangementId,
      reason: req.body?.reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data: { arrangement } });
  } catch (err) {
    return next(err);
  }
}

async function listPaymentApprovalLimits(req, res, next) {
  try {
    const limits = await billingService.listPaymentApprovalLimits();
    return res.status(200).json({ success: true, data: { limits } });
  } catch (err) {
    return next(err);
  }
}

async function upsertPaymentApprovalLimit(req, res, next) {
  try {
    const body = req.body || {};
    const limits = await billingService.upsertPaymentApprovalLimit({
      scopeType: body.scope_type,
      roleId: body.role_id ? parsePositiveInt(body.role_id) : null,
      userId: body.user_id ? parsePositiveInt(body.user_id) : null,
      maxApprovalAmount: body.max_approval_amount ?? null,
      isUnlimited: Boolean(body.is_unlimited),
      isActive: body.is_active === undefined ? true : Boolean(body.is_active),
      notes: body.notes || null,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data: { limits } });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  listChartOfAccounts,
  createAccount,
  listJournalEntries,
  getJournalEntryDetail,
  createManualJournalEntry,
  reverseJournalEntry,
  getTrialBalance,
  getIncomeStatement,
  getBalanceSheet,
  getArApAgingReport,
  getGlOperationalReconciliation,
  listExpenses,
  createExpense,
  approveExpense,
  rejectExpense,
  payExpense,
  listOtherIncome,
  recordOtherIncome,
  listVendors,
  createVendor,
  listApBills,
  createApBill,
  approveApBill,
  payApBill,
  listBankAccounts,
  createBankAccount,
  listBankReconciliations,
  recordBankReconciliation,
  approveBankReconciliation,
  listTariffChangeRequests,
  createTariffChangeRequest,
  approveTariffChangeRequest,
  rejectTariffChangeRequest,
  getVisitPaymentGateSummary,
  authorizeEmergencyException,
  listEmergencyExceptionFollowups,
  resolveEmergencyExceptionFollowup,
  syncVisitPaymentGates,
  listTariffImports,
  listPendingPayments,
  approvePayment,
  rejectPayment,
  resolveRejectedPaymentCash,
  approveDeposit,
  rejectDeposit,
  listPaymentArrangements,
  requestPaymentArrangement,
  approvePaymentArrangement,
  rejectPaymentArrangement,
  revokePaymentArrangement,
  listPaymentApprovalLimits,
  upsertPaymentApprovalLimit,
};
