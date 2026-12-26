const express = require('express');
const { authenticateUser, requireAnyPermission, requirePermission } = require('../middleware/auth.middleware');
const { mfaVerifyRateLimiter } = require('../middleware/rateLimit.middleware');
const financeController = require('../controllers/finance.controller');
const managementFinanceController = require('../controllers/managementFinance.controller');
const stage4cController = require('../controllers/stage4cFinance.controller');
const stage4dController = require('../controllers/stage4dAnalytics.controller');
const stage4fController = require('../controllers/stage4fSubledgers.controller');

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
  requireAnyPermission('finance.reports.view', 'finance.invoices.view', 'finance.approve'),
  financeController.getTrialBalance
);
router.get(
  '/reports/income-statement',
  authenticateUser,
  requireAnyPermission('finance.reports.view', 'finance.invoices.view', 'finance.approve'),
  financeController.getIncomeStatement
);
router.get(
  '/reports/balance-sheet',
  authenticateUser,
  requireAnyPermission('finance.reports.view', 'finance.invoices.view', 'finance.approve'),
  financeController.getBalanceSheet
);
router.get(
  '/reports/aging',
  authenticateUser,
  requireAnyPermission('finance.patient_ar.view', 'finance.invoices.view', 'finance.approve'),
  financeController.getArApAgingReport
);
router.get(
  '/reports/gl-reconciliation',
  authenticateUser,
  requireAnyPermission('finance.reports.view', 'finance.invoices.view', 'finance.approve'),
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
    'triage.view',
    'nursing.procedures.record',
    'consultations.view',
    'lab.view',
    'imaging.view',
    'pharmacy.view',
    'finance.invoices.view',
    'finance.payments.collect',
    'billing.manage',
    'finance.approve'
  ),
  financeController.getVisitPaymentGateSummary
);
router.post(
  '/visits/:visitId/emergency-exception',
  authenticateUser,
  requireAnyPermission('consultations.create', 'consultations.update', 'triage.record'),
  financeController.authorizeEmergencyException
);
router.get(
  '/emergency-exceptions',
  authenticateUser,
  requireAnyPermission('finance.invoices.view', 'finance.approve', 'billing.manage', 'reports.view'),
  financeController.listEmergencyExceptionFollowups
);
router.post(
  '/emergency-exceptions/:visitId/resolve',
  authenticateUser,
  requireAnyPermission('billing.manage', 'finance.approve'),
  financeController.resolveEmergencyExceptionFollowup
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

// Phase 1 — Universal Payment Authorization, Rejected Cash Resolution, Deposit Approval, Arrangements & Limits
router.get(
  '/payments/pending',
  authenticateUser,
  requireAnyPermission('finance.payments.approve', 'finance.approve', 'finance.invoices.view'),
  financeController.listPendingPayments
);
router.post(
  '/payments/:id/approve',
  authenticateUser,
  requirePermission('finance.payments.approve'),
  financeController.approvePayment
);
router.post(
  '/payments/:id/reject',
  authenticateUser,
  requirePermission('finance.payments.approve'),
  financeController.rejectPayment
);
router.post(
  '/payments/:id/resolve-rejected-cash',
  authenticateUser,
  requireAnyPermission('finance.payments.approve', 'finance.approve', 'finance.shifts.manage'),
  financeController.resolveRejectedPaymentCash
);
router.post(
  '/deposits/:id/approve',
  authenticateUser,
  requirePermission('finance.payments.approve'),
  financeController.approveDeposit
);
router.post(
  '/deposits/:id/reject',
  authenticateUser,
  requirePermission('finance.payments.approve'),
  financeController.rejectDeposit
);
router.get(
  '/payment-arrangements',
  authenticateUser,
  requireAnyPermission('finance.invoices.view', 'finance.approve', 'billing.manage', 'finance.payments.approve'),
  financeController.listPaymentArrangements
);
router.post(
  '/payment-arrangements',
  authenticateUser,
  requireAnyPermission('finance.invoices.create', 'billing.manage', 'finance.approve'),
  financeController.requestPaymentArrangement
);
router.post(
  '/payment-arrangements/:id/approve',
  authenticateUser,
  requireAnyPermission('finance.approve', 'finance.payments.approve'),
  financeController.approvePaymentArrangement
);
router.post(
  '/payment-arrangements/:id/reject',
  authenticateUser,
  requireAnyPermission('finance.approve', 'finance.payments.approve'),
  financeController.rejectPaymentArrangement
);
router.post(
  '/payment-arrangements/:id/revoke',
  authenticateUser,
  requireAnyPermission('finance.approve', 'finance.payments.approve'),
  financeController.revokePaymentArrangement
);
router.get(
  '/approval-limits',
  authenticateUser,
  requireAnyPermission('finance.payments.approve', 'finance.approve', 'reports.view'),
  financeController.listPaymentApprovalLimits
);
router.put(
  '/approval-limits',
  authenticateUser,
  requirePermission('finance.payments.approve'),
  financeController.upsertPaymentApprovalLimit
);

// Stage 10 — Management Finance Dashboards (Stage 4B separated permissions)
router.get(
  '/management/overview',
  authenticateUser,
  requireAnyPermission('finance.reports.view', 'finance.approve', 'billing.manage'),
  managementFinanceController.getOverview
);
router.get(
  '/management/patient-ar',
  authenticateUser,
  requireAnyPermission('finance.patient_ar.view', 'finance.approve', 'billing.manage'),
  managementFinanceController.getPatientAr
);
router.get(
  '/management/insurance-receivables',
  authenticateUser,
  requireAnyPermission('finance.reports.view', 'finance.patient_ar.view', 'finance.approve', 'billing.manage', 'insurance.view'),
  managementFinanceController.getInsuranceReceivables
);
router.get(
  '/management/cashier-performance',
  authenticateUser,
  requireAnyPermission('finance.cashier_reports.view', 'finance.approve', 'billing.manage', 'finance.payments.collect', 'finance.shifts.manage'),
  managementFinanceController.getCashierPerformance
);

// Stage 4C — Cash Flow Statement
router.get(
  '/reports/cash-flow',
  authenticateUser,
  requireAnyPermission('finance.cash_flow.view', 'finance.reports.view', 'finance.approve'),
  stage4cController.getCashFlow
);

// Stage 4C — Bank Reconciliation (Extended Matching, Adjustments & Completion)
router.post(
  '/bank-reconciliations/open',
  authenticateUser,
  requireAnyPermission('finance.bank_recon.manage', 'finance.bank_recon.approve'),
  stage4cController.openBankReconciliation
);
router.post(
  '/bank-reconciliations/adjustments/:adjustmentId/approve',
  authenticateUser,
  requirePermission('finance.bank_recon.approve'),
  stage4cController.approveBankAdjustment
);
router.get(
  '/bank-reconciliations/:id',
  authenticateUser,
  requireAnyPermission('finance.bank_recon.view', 'finance.bank_recon.manage', 'finance.bank_recon.approve'),
  stage4cController.getBankReconciliationDetail
);
router.post(
  '/bank-reconciliations/:id/import-lines',
  authenticateUser,
  requirePermission('finance.bank_recon.manage'),
  stage4cController.importBankStatementLines
);
router.get(
  '/bank-reconciliations/:id/suggest-matches',
  authenticateUser,
  requireAnyPermission('finance.bank_recon.view', 'finance.bank_recon.manage'),
  stage4cController.suggestBankMatches
);
router.post(
  '/bank-reconciliations/:id/match',
  authenticateUser,
  requireAnyPermission('finance.bank_recon.manage', 'finance.bank_recon.approve'),
  stage4cController.matchBankStatementLine
);
router.post(
  '/bank-reconciliations/:id/adjustments',
  authenticateUser,
  requirePermission('finance.bank_recon.manage'),
  stage4cController.requestBankAdjustment
);
router.post(
  '/bank-reconciliations/:id/complete',
  authenticateUser,
  requireAnyPermission('finance.bank_recon.manage', 'finance.bank_recon.approve'),
  stage4cController.completeBankReconciliation
);

// Stage 4C — Mobile Money, Payment Gateway & Insurance Settlement Reconciliations
router.get(
  '/settlement-reconciliations',
  authenticateUser,
  requireAnyPermission('finance.bank_recon.view', 'finance.settlement_recon.manage', 'finance.settlement_recon.approve', 'finance.reports.view'),
  stage4cController.listSettlementReconciliations
);
router.post(
  '/settlement-reconciliations',
  authenticateUser,
  requirePermission('finance.settlement_recon.manage'),
  stage4cController.createSettlementReconciliation
);
router.get(
  '/settlement-reconciliations/:id',
  authenticateUser,
  requireAnyPermission('finance.bank_recon.view', 'finance.settlement_recon.manage', 'finance.settlement_recon.approve'),
  stage4cController.getSettlementReconciliationDetail
);
router.post(
  '/settlement-reconciliations/:id/import-lines',
  authenticateUser,
  requirePermission('finance.settlement_recon.manage'),
  stage4cController.importSettlementLines
);
router.post(
  '/settlement-reconciliations/:id/match',
  authenticateUser,
  requireAnyPermission('finance.settlement_recon.manage', 'finance.settlement_recon.approve'),
  stage4cController.matchSettlementLine
);
router.post(
  '/settlement-reconciliations/:id/approve',
  authenticateUser,
  requirePermission('finance.settlement_recon.approve'),
  stage4cController.approveSettlementReconciliation
);

// Stage 4C — Notes to Financial Statements
router.get(
  '/notes',
  authenticateUser,
  requireAnyPermission('finance.notes.view', 'finance.reports.view'),
  stage4cController.listFinancialNotes
);
router.post(
  '/notes',
  authenticateUser,
  requirePermission('finance.notes.edit'),
  stage4cController.upsertFinancialNote
);
router.post(
  '/notes/:id/approve',
  authenticateUser,
  requirePermission('finance.notes.approve'),
  stage4cController.approveFinancialNote
);
router.get(
  '/notes/:id/versions',
  authenticateUser,
  requireAnyPermission('finance.notes.view', 'finance.notes.edit', 'finance.notes.approve'),
  stage4cController.getFinancialNoteVersions
);

// Stage 4C — Accounting Periods & Period Close
router.get(
  '/periods',
  authenticateUser,
  requireAnyPermission('finance.periods.manage', 'finance.periods.close', 'finance.reports.view', 'finance.cash_flow.view'),
  stage4cController.listAccountingPeriods
);
router.post(
  '/periods',
  authenticateUser,
  requireAnyPermission('finance.periods.manage', 'finance.periods.close'),
  stage4cController.createAccountingPeriod
);
router.post(
  '/periods/:id/pre-close-check',
  authenticateUser,
  requireAnyPermission('finance.periods.manage', 'finance.periods.close'),
  stage4cController.runPreCloseValidation
);
router.post(
  '/periods/:id/close',
  authenticateUser,
  requirePermission('finance.periods.close'),
  stage4cController.closeAccountingPeriod
);
router.post(
  '/periods/:id/request-reopen',
  authenticateUser,
  requireAnyPermission('finance.periods.manage', 'finance.periods.close'),
  stage4cController.requestPeriodReopen
);
router.post(
  '/periods/:id/approve-reopen',
  authenticateUser,
  requirePermission('finance.periods.close'),
  stage4cController.approvePeriodReopen
);
router.get(
  '/periods/:id/events',
  authenticateUser,
  requireAnyPermission('finance.periods.manage', 'finance.periods.close', 'finance.reports.view'),
  stage4cController.getPeriodEvents
);

// Stage 4D — Doctor Revenue Attribution, Comparisons, Consolidated Dashboard, Drilldowns, Saved Reports & Export/Print
router.get(
  '/management/doctor-attribution',
  authenticateUser,
  requireAnyPermission('finance.doctor_analytics.view', 'finance.reports.view', 'finance.approve'),
  stage4dController.getDoctorAttribution
);
router.get(
  '/management/doctor-comparisons',
  authenticateUser,
  requireAnyPermission('finance.doctor_analytics.view', 'finance.reports.view', 'finance.approve'),
  stage4dController.getDoctorComparisons
);
router.get(
  '/management/consolidated-dashboard',
  authenticateUser,
  requireAnyPermission('finance.reports.view', 'finance.approve', 'billing.manage'),
  stage4dController.getConsolidatedDashboard
);
router.get(
  '/management/drilldown',
  authenticateUser,
  requireAnyPermission('finance.reports.view', 'finance.doctor_analytics.view', 'finance.approve', 'billing.manage'),
  stage4dController.getDrilldown
);
router.get(
  '/saved-reports',
  authenticateUser,
  requirePermission('finance.saved_reports.manage'),
  stage4dController.listSavedReports
);
router.post(
  '/saved-reports',
  authenticateUser,
  requirePermission('finance.saved_reports.manage'),
  stage4dController.createSavedReport
);
router.patch(
  '/saved-reports/:id',
  authenticateUser,
  requirePermission('finance.saved_reports.manage'),
  stage4dController.updateSavedReport
);
router.delete(
  '/saved-reports/:id',
  authenticateUser,
  requirePermission('finance.saved_reports.manage'),
  stage4dController.deleteSavedReport
);
router.post(
  '/saved-reports/:id/execute',
  authenticateUser,
  requirePermission('finance.saved_reports.manage'),
  stage4dController.executeSavedReport
);
router.get(
  '/reports/export-print',
  authenticateUser,
  requireAnyPermission('finance.reports.print', 'finance.export'),
  stage4dController.exportOrPrintReport
);

// ============================================================================
// STAGE 4F: FINANCIAL SUBLEDGERS, POLICIES & GL RECONCILIATION
// ============================================================================

router.get(
  '/accounting-policies',
  authenticateUser,
  requireAnyPermission('finance.reports.view', 'finance.expenses.manage', 'finance.approve'),
  stage4fController.getAccountingPolicy
);
router.put(
  '/accounting-policies',
  authenticateUser,
  requirePermission('finance.approve'),
  stage4fController.upsertAccountingPolicy
);

// Fixed Assets
router.get(
  '/fixed-assets',
  authenticateUser,
  requireAnyPermission('assets.view', 'finance.reports.view', 'finance.approve'),
  stage4fController.listFixedAssets
);
router.post(
  '/fixed-assets',
  authenticateUser,
  requireAnyPermission('assets.manage', 'finance.expenses.manage'),
  stage4fController.registerFixedAsset
);
router.post(
  '/fixed-assets/:id/capitalize',
  authenticateUser,
  requirePermission('finance.approve'),
  stage4fController.capitalizeFixedAsset
);
router.post(
  '/fixed-assets/:id/depreciation-runs',
  authenticateUser,
  requireAnyPermission('assets.manage', 'finance.expenses.manage'),
  stage4fController.generateDepreciationRun
);
router.post(
  '/fixed-assets/depreciation-runs/:runId/approve',
  authenticateUser,
  requirePermission('finance.approve'),
  stage4fController.approveDepreciationRun
);
router.post(
  '/fixed-assets/:id/disposals',
  authenticateUser,
  requireAnyPermission('assets.manage', 'finance.expenses.manage'),
  stage4fController.requestAssetDisposal
);
router.post(
  '/fixed-assets/disposals/:disposalId/approve',
  authenticateUser,
  requirePermission('finance.approve'),
  stage4fController.approveAssetDisposal
);

// Inventory Valuation
router.get(
  '/inventory-valuation',
  authenticateUser,
  requireAnyPermission('inventory.view', 'finance.reports.view', 'finance.approve'),
  stage4fController.getInventoryValuationSummary
);
router.post(
  '/inventory-valuation/events',
  authenticateUser,
  requireAnyPermission('inventory.issue', 'finance.expenses.manage'),
  stage4fController.recordInventoryValuationEvent
);
router.post(
  '/inventory-valuation/events/:id/approve',
  authenticateUser,
  requirePermission('finance.approve'),
  stage4fController.approveInventoryValuationEvent
);

// Borrowings & Loans
router.get(
  '/borrowings',
  authenticateUser,
  requireAnyPermission('finance.reports.view', 'finance.approve', 'finance.expenses.manage'),
  stage4fController.listBorrowings
);
router.post(
  '/borrowings',
  authenticateUser,
  requireAnyPermission('finance.expenses.manage', 'finance.approve'),
  stage4fController.createBorrowing
);
router.post(
  '/borrowings/:id/approve-disburse',
  authenticateUser,
  requirePermission('finance.approve'),
  stage4fController.approveAndDisburseBorrowing
);
router.post(
  '/borrowings/:id/transactions',
  authenticateUser,
  requireAnyPermission('finance.expenses.manage', 'finance.approve'),
  stage4fController.recordBorrowingTransaction
);
router.post(
  '/borrowings/transactions/:txId/approve',
  authenticateUser,
  requirePermission('finance.approve'),
  stage4fController.approveBorrowingTransaction
);

// Related Parties
router.get(
  '/related-parties',
  authenticateUser,
  requireAnyPermission('finance.reports.view', 'finance.approve', 'finance.notes.view'),
  stage4fController.listRelatedParties
);
router.post(
  '/related-parties',
  authenticateUser,
  requireAnyPermission('finance.expenses.manage', 'finance.notes.edit', 'finance.approve'),
  stage4fController.createRelatedParty
);
router.post(
  '/related-parties/:id/approve',
  authenticateUser,
  requirePermission('finance.approve'),
  stage4fController.approveRelatedParty
);
router.post(
  '/related-parties/:id/transactions',
  authenticateUser,
  requireAnyPermission('finance.expenses.manage', 'finance.notes.edit', 'finance.approve'),
  stage4fController.recordRelatedPartyTransaction
);
router.post(
  '/related-parties/transactions/:txId/approve',
  authenticateUser,
  requirePermission('finance.approve'),
  stage4fController.approveRelatedPartyTransaction
);

// Subledger-to-GL Reconciliation
router.get(
  '/subledger-reconciliation',
  authenticateUser,
  requireAnyPermission('finance.reports.view', 'finance.approve'),
  stage4fController.getSubledgerGlReconciliation
);

module.exports = router;
