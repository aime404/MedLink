const accountingService = require('../services/accounting.service');
const paymentGateService = require('../services/paymentGate.service');
const tariffImportService = require('../services/tariffImport.service');
const { withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { extractRequestMeta } = require('../services/audit.service');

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
    const data = await accountingService.getTrialBalance({
      dateFrom: req.query.date_from || null,
      dateTo: req.query.date_to || null,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getIncomeStatement(req, res, next) {
  try {
    const data = await accountingService.getIncomeStatement({
      dateFrom: req.query.date_from || null,
      dateTo: req.query.date_to || null,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getBalanceSheet(req, res, next) {
  try {
    const data = await accountingService.getBalanceSheet({
      asOf: req.query.as_of || null,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getArApAgingReport(req, res, next) {
  try {
    const data = await accountingService.getArApAgingReport();
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getGlOperationalReconciliation(req, res, next) {
  try {
    const data = await accountingService.getGlOperationalReconciliation();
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
    const data = await accountingService.listExpenses({ status: req.query.status || null });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function createExpense(req, res, next) {
  try {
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

async function getVisitPaymentGateSummary(req, res, next) {
  try {
    const visitId = parsePositiveInt(req.params.visitId);
    if (!visitId) throw new AppError(400, 'Invalid visit ID.', 'VALIDATION_ERROR');
    const data = await paymentGateService.getVisitPaymentGateSummary(visitId);
    return res.status(200).json({ success: true, data });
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
};
