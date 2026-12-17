const express = require('express');
const { authenticateUser, requireAnyPermission, requirePermission } = require('../middleware/auth.middleware');
const { mfaVerifyRateLimiter } = require('../middleware/rateLimit.middleware');
const financeController = require('../controllers/finance.controller');

const router = express.Router();

// General Ledger & Chart of Accounts
router.get(
  '/accounts',
  authenticateUser,
  requireAnyPermission('finance.invoices.view', 'finance.expenses.manage', 'finance.approve', 'reports.view'),
  financeController.listChartOfAccounts
);
router.post(
  '/accounts',
  authenticateUser,
  requireAnyPermission('finance.approve', 'billing.manage'),
  financeController.createAccount
);
router.get(
  '/journal-entries',
  authenticateUser,
  requireAnyPermission('finance.invoices.view', 'finance.expenses.manage', 'finance.approve', 'reports.view'),
  financeController.listJournalEntries
);
router.get(
  '/journal-entries/:id',
  authenticateUser,
  requireAnyPermission('finance.invoices.view', 'finance.expenses.manage', 'finance.approve', 'reports.view'),
  financeController.getJournalEntryDetail
);
router.post(
  '/journal-entries',
  authenticateUser,
  requireAnyPermission('finance.expenses.manage', 'finance.approve'),
  financeController.createManualJournalEntry
);
router.post(
  '/journal-entries/:id/reverse',
  authenticateUser,
  requirePermission('finance.approve'),
  financeController.reverseJournalEntry
);

// Financial Statements & AR/AP Aging
router.get(
  '/reports/trial-balance',
  authenticateUser,
  requireAnyPermission('reports.view', 'finance.invoices.view', 'finance.approve'),
  financeController.getTrialBalance
);
router.get(
  '/reports/income-statement',
  authenticateUser,
  requireAnyPermission('reports.view', 'finance.invoices.view', 'finance.approve'),
  financeController.getIncomeStatement
);
router.get(
  '/reports/balance-sheet',
  authenticateUser,
  requireAnyPermission('reports.view', 'finance.invoices.view', 'finance.approve'),
  financeController.getBalanceSheet
);
router.get(
  '/reports/aging',
  authenticateUser,
  requireAnyPermission('reports.view', 'finance.invoices.view', 'finance.approve'),
  financeController.getArApAgingReport
);
router.get(
  '/reports/gl-reconciliation',
  authenticateUser,
  requireAnyPermission('reports.view', 'finance.invoices.view', 'finance.approve'),
  financeController.getGlOperationalReconciliation
);

// Expenses & Other Income
router.get(
  '/expenses',
  authenticateUser,
  requireAnyPermission('finance.expenses.manage', 'finance.approve', 'reports.view'),
  financeController.listExpenses
);
router.post(
  '/expenses',
  authenticateUser,
  requirePermission('finance.expenses.manage'),
  financeController.createExpense
);
router.post(
  '/expenses/:id/approve',
  authenticateUser,
  requirePermission('finance.approve'),
  financeController.approveExpense
);
router.post(
  '/expenses/:id/reject',
  authenticateUser,
  requirePermission('finance.approve'),
  financeController.rejectExpense
);
router.post(
  '/expenses/:id/pay',
  authenticateUser,
  requireAnyPermission('finance.expenses.manage', 'finance.approve'),
  financeController.payExpense
);

router.get(
  '/other-income',
  authenticateUser,
  requireAnyPermission('finance.expenses.manage', 'finance.invoices.view', 'finance.approve', 'reports.view'),
  financeController.listOtherIncome
);
router.post(
  '/other-income',
  authenticateUser,
  requireAnyPermission('finance.expenses.manage', 'finance.payments.collect', 'finance.approve'),
  financeController.recordOtherIncome
);

// Accounts Payable
router.get(
  '/vendors',
  authenticateUser,
  requireAnyPermission('finance.expenses.manage', 'finance.approve', 'reports.view'),
  financeController.listVendors
);
router.post(
  '/vendors',
  authenticateUser,
  requireAnyPermission('finance.expenses.manage', 'finance.approve'),
  financeController.createVendor
);
router.get(
  '/ap-bills',
  authenticateUser,
  requireAnyPermission('finance.expenses.manage', 'finance.approve', 'reports.view'),
  financeController.listApBills
);
router.post(
  '/ap-bills',
  authenticateUser,
  requirePermission('finance.expenses.manage'),
  financeController.createApBill
);
router.post(
  '/ap-bills/:id/approve',
  authenticateUser,
  requirePermission('finance.approve'),
  financeController.approveApBill
);
router.post(
  '/ap-bills/:id/pay',
  authenticateUser,
  requireAnyPermission('finance.expenses.manage', 'finance.approve'),
  financeController.payApBill
);

// Bank Accounts & Reconciliation
router.get(
  '/bank-accounts',
  authenticateUser,
  requireAnyPermission('finance.shifts.manage', 'finance.expenses.manage', 'finance.approve', 'reports.view'),
  financeController.listBankAccounts
);
router.post(
  '/bank-accounts',
  authenticateUser,
  requirePermission('finance.approve'),
  financeController.createBankAccount
);
router.get(
  '/bank-reconciliations',
  authenticateUser,
  requireAnyPermission('finance.shifts.manage', 'finance.expenses.manage', 'finance.approve', 'reports.view'),
  financeController.listBankReconciliations
);
router.post(
  '/bank-reconciliations',
  authenticateUser,
  requireAnyPermission('finance.shifts.manage', 'finance.expenses.manage', 'finance.approve'),
  financeController.recordBankReconciliation
);
router.post(
  '/bank-reconciliations/:id/approve',
  authenticateUser,
  requirePermission('finance.approve'),
  financeController.approveBankReconciliation
);

// Tariff Change Requests (Director of Finance Approval + TOTP Step-Up)
router.get(
  '/tariff-requests',
  authenticateUser,
  requireAnyPermission('billing.tariffs.manage', 'billing.manage', 'finance.approve', 'finance.invoices.view'),
  financeController.listTariffChangeRequests
);
router.post(
  '/tariff-requests',
  authenticateUser,
  requireAnyPermission('billing.tariffs.manage', 'billing.manage', 'finance.expenses.manage'),
  financeController.createTariffChangeRequest
);
router.post(
  '/tariff-requests/:id/approve',
  authenticateUser,
  mfaVerifyRateLimiter,
  requirePermission('finance.approve'),
  financeController.approveTariffChangeRequest
);
router.post(
  '/tariff-requests/:id/reject',
  authenticateUser,
  mfaVerifyRateLimiter,
  requirePermission('finance.approve'),
  financeController.rejectTariffChangeRequest
);

// Stage 3: Visit Payment Gates & Emergency Clinical Exceptions
router.get(
  '/visits/:visitId/payment-gates',
  authenticateUser,
  requireAnyPermission(
    'visits.view',
    'consultations.view',
    'lab.view',
    'pharmacy.view',
    'finance.invoices.view',
    'finance.payments.collect',
    'finance.approve'
  ),
  financeController.getVisitPaymentGateSummary
);
router.post(
  '/visits/:visitId/emergency-exception',
  authenticateUser,
  requireAnyPermission('consultations.create', 'triage.record', 'billing.clearance.approve', 'finance.approve'),
  financeController.authorizeEmergencyException
);
router.post(
  '/visits/:visitId/sync-gates',
  authenticateUser,
  requireAnyPermission('finance.payments.collect', 'finance.invoices.create', 'billing.clearance.approve', 'finance.approve'),
  financeController.syncVisitPaymentGates
);

router.get(
  '/tariff-imports',
  authenticateUser,
  requireAnyPermission('billing.tariffs.manage', 'billing.manage', 'finance.approve', 'reports.view'),
  financeController.listTariffImports
);

module.exports = router;
