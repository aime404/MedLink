const express = require('express');
const {
  authenticateUser,
  requirePermission,
  requireAnyPermission,
} = require('../middleware/auth.middleware');
const { mfaVerifyRateLimiter } = require('../middleware/rateLimit.middleware');
const billingController = require('../controllers/billing.controller');

const router = express.Router();

// Service Catalogue & Controlled Tariff Directory
router.get(
  '/services',
  authenticateUser,
  requireAnyPermission(
    'finance.invoices.view',
    'finance.invoices.create',
    'billing.manage',
    'billing.tariffs.manage',
    'insurance.view',
    'nursing.procedures.record',
    'consultations.view',
    'consultations.create',
    'orders.create'
  ),
  billingController.listServiceCatalog
);

router.post(
  '/services',
  authenticateUser,
  requireAnyPermission('billing.tariffs.manage', 'billing.manage', 'finance.approve'),
  billingController.createService
);

router.patch(
  '/services/:id',
  authenticateUser,
  requireAnyPermission('billing.tariffs.manage', 'billing.manage', 'finance.approve'),
  billingController.updateService
);

router.get(
  '/tariffs',
  authenticateUser,
  requireAnyPermission('finance.invoices.view', 'finance.invoices.create', 'billing.manage', 'billing.tariffs.manage', 'insurance.view'),
  billingController.listTariffs
);

router.put(
  '/tariffs',
  authenticateUser,
  requireAnyPermission('billing.tariffs.manage', 'billing.manage', 'finance.approve'),
  billingController.upsertTariff
);

router.get(
  '/insurance-catalog',
  authenticateUser,
  requireAnyPermission('insurance.view', 'patients.insurance.manage', 'finance.invoices.view', 'finance.invoices.create', 'billing.manage'),
  billingController.listInsuranceCatalog
);

router.post(
  '/insurance-plans',
  authenticateUser,
  requireAnyPermission('insurance.claims.manage', 'billing.manage', 'finance.approve'),
  billingController.createInsurancePlan
);

router.put(
  '/insurance-plans/:id',
  authenticateUser,
  requireAnyPermission('insurance.claims.manage', 'billing.manage', 'finance.approve'),
  billingController.updateInsurancePlan
);

router.post(
  '/insurance-plans/:planId/rules',
  authenticateUser,
  requireAnyPermission('insurance.claims.manage', 'billing.manage', 'finance.approve'),
  billingController.createCoverageRule
);

router.put(
  '/coverage-rules/:id',
  authenticateUser,
  requireAnyPermission('insurance.claims.manage', 'billing.manage', 'finance.approve'),
  billingController.updateCoverageRule
);

// Insurance providers & patient memberships
router.get(
  '/insurers',
  authenticateUser,
  requireAnyPermission('insurance.view', 'finance.invoices.view', 'finance.invoices.create', 'billing.manage'),
  billingController.listInsurers
);

router.post(
  '/insurers',
  authenticateUser,
  requireAnyPermission('insurance.claims.manage', 'billing.manage'),
  billingController.createInsurer
);

router.get(
  '/patient-insurances',
  authenticateUser,
  requireAnyPermission('insurance.view', 'patients.insurance.manage', 'finance.invoices.view', 'finance.invoices.create', 'billing.manage'),
  billingController.listPatientInsurances
);

router.post(
  '/patient-insurances',
  authenticateUser,
  requireAnyPermission('insurance.claims.manage', 'billing.manage'),
  billingController.createPatientInsurance
);

router.post(
  '/patient-insurances/registration',
  authenticateUser,
  requirePermission('patients.insurance.manage'),
  billingController.savePatientInsuranceRegistration
);

router.patch(
  '/patient-insurances/:id/registration',
  authenticateUser,
  requirePermission('patients.insurance.manage'),
  billingController.savePatientInsuranceRegistration
);

router.patch(
  '/patient-insurances/:id',
  authenticateUser,
  requireAnyPermission('insurance.claims.manage', 'insurance.claims.approve', 'billing.manage'),
  billingController.updatePatientInsurance
);

// Visit discovery & chargeable events (dispensations + lab/imaging/procedures + consultations)
router.get(
  '/visits',
  authenticateUser,
  requireAnyPermission('finance.invoices.create', 'billing.manage', 'finance.invoices.view', 'finance.payments.collect'),
  billingController.listBillableVisits
);

router.get(
  '/visits/:visitId/billing-events',
  authenticateUser,
  requireAnyPermission('finance.invoices.view', 'finance.invoices.create', 'billing.manage'),
  billingController.listVisitBillingEvents
);

router.post(
  '/visits/:visitId/confirm-insurance',
  authenticateUser,
  requireAnyPermission('visits.create', 'patients.update', 'insurance.claims.manage', 'billing.manage'),
  billingController.confirmVisitInsurance
);

router.get(
  '/visits/:visitId/coverage-preview',
  authenticateUser,
  requireAnyPermission('finance.invoices.view', 'insurance.view', 'billing.manage'),
  billingController.previewVisitCoverage
);

router.post(
  '/visits/:visitId/auto-invoice',
  authenticateUser,
  requireAnyPermission('finance.invoices.create', 'billing.manage', 'finance.payments.collect'),
  billingController.autoGenerateVisitInvoice
);

router.get(
  '/visits/:visitId/chargeable-events',
  authenticateUser,
  requireAnyPermission('finance.invoices.view', 'finance.invoices.create', 'billing.manage', 'finance.payments.collect'),
  billingController.getVisitChargeableEvents
);

// Invoices CRUD, issuing, adjustments/credit notes & cancellation
router.get(
  '/invoices',
  authenticateUser,
  requireAnyPermission('finance.invoices.view', 'billing.manage', 'finance.payments.collect'),
  billingController.listInvoices
);

router.get(
  '/invoices/:id',
  authenticateUser,
  requireAnyPermission('finance.invoices.view', 'billing.manage', 'finance.payments.collect'),
  billingController.getInvoiceDetail
);

router.post(
  '/invoices',
  authenticateUser,
  requireAnyPermission('finance.invoices.create', 'billing.manage', 'finance.payments.collect'),
  billingController.createInvoice
);

router.post(
  '/invoices/:id/issue',
  authenticateUser,
  requireAnyPermission('finance.invoices.create', 'billing.manage', 'finance.approve'),
  billingController.issueInvoice
);

router.post(
  '/invoices/:id/items',
  authenticateUser,
  requireAnyPermission('finance.invoices.create', 'billing.manage'),
  billingController.addDraftItem
);

router.post(
  '/invoices/:id/adjustments',
  authenticateUser,
  requireAnyPermission('finance.approve', 'billing.manage'),
  billingController.adjustInvoice
);

router.post(
  '/invoices/:id/cancel',
  authenticateUser,
  requireAnyPermission('finance.approve', 'billing.manage'),
  billingController.cancelInvoice
);

router.post(
  '/invoices/:id/payment-arrangement',
  authenticateUser,
  requireAnyPermission('finance.invoices.create', 'billing.manage', 'finance.approve'),
  billingController.attachArrangementToInvoice
);

// Payments & receipts
router.get(
  '/payments',
  authenticateUser,
  requireAnyPermission('finance.invoices.view', 'finance.payments.collect', 'billing.manage', 'reports.view'),
  billingController.listPayments
);

router.post(
  '/invoices/:id/payments',
  authenticateUser,
  requirePermission('finance.payments.collect'),
  billingController.recordPayment
);

router.post(
  '/payments/:id/reverse',
  authenticateUser,
  requireAnyPermission('finance.approve', 'billing.manage'),
  billingController.reversePayment
);

router.post(
  '/payments/:id/refund',
  authenticateUser,
  billingController.refundPayment
);

// Two-stage refund requests & Director-of-Finance-only approval workflow
router.get(
  '/refund-requests',
  authenticateUser,
  requireAnyPermission('finance.invoices.view', 'finance.payments.collect', 'finance.refunds.manage', 'finance.approve'),
  billingController.listRefundRequests
);

router.get(
  '/refund-requests/:id',
  authenticateUser,
  requireAnyPermission('finance.invoices.view', 'finance.payments.collect', 'finance.refunds.manage', 'finance.approve'),
  billingController.getRefundRequestDetail
);

router.post(
  '/refund-requests',
  authenticateUser,
  requireAnyPermission('finance.payments.collect', 'finance.refunds.manage', 'finance.approve'),
  billingController.createRefundRequest
);

router.post(
  '/refund-requests/:id/review',
  authenticateUser,
  requireAnyPermission('finance.invoices.view', 'finance.refunds.manage', 'finance.approve'),
  billingController.reviewRefundRequest
);

router.post(
  '/refund-requests/:id/challenge',
  authenticateUser,
  requirePermission('finance.approve'),
  billingController.requestRefundChallenge
);

router.post(
  '/refund-requests/:id/approve',
  authenticateUser,
  requirePermission('finance.approve'),
  mfaVerifyRateLimiter,
  billingController.approveRefundRequest
);

router.post(
  '/refund-requests/:id/reject',
  authenticateUser,
  requirePermission('finance.approve'),
  mfaVerifyRateLimiter,
  billingController.rejectRefundRequest
);

router.post(
  '/refund-requests/:id/cancel',
  authenticateUser,
  requireAnyPermission('finance.payments.collect', 'finance.refunds.manage', 'finance.approve'),
  billingController.cancelRefundRequest
);

router.post(
  '/refund-requests/:id/execute',
  authenticateUser,
  requireAnyPermission('finance.payments.collect', 'finance.refunds.manage', 'finance.approve'),
  billingController.executeRefundRequest
);

// Patient advance deposits & invoice allocations
router.get(
  '/deposits',
  authenticateUser,
  requireAnyPermission('finance.invoices.view', 'finance.payments.collect', 'billing.manage', 'reports.view'),
  billingController.listDeposits
);

router.post(
  '/deposits',
  authenticateUser,
  requirePermission('finance.payments.collect'),
  billingController.recordDeposit
);

router.post(
  '/deposits/:id/allocate',
  authenticateUser,
  requireAnyPermission('finance.payments.collect', 'finance.invoices.create', 'billing.manage'),
  billingController.allocateDeposit
);

// Insurance claims lifecycle
router.get(
  '/claims',
  authenticateUser,
  requireAnyPermission('insurance.view', 'finance.invoices.view', 'reports.view'),
  billingController.listClaims
);

router.get(
  '/claims/:id',
  authenticateUser,
  requireAnyPermission('insurance.view', 'finance.invoices.view', 'reports.view'),
  billingController.getClaimDetail
);

router.post(
  '/claims',
  authenticateUser,
  requireAnyPermission('insurance.claims.manage', 'billing.manage'),
  billingController.createClaim
);

router.post(
  '/claims/:id/adjudicate',
  authenticateUser,
  requirePermission('insurance.claims.approve'),
  billingController.adjudicateClaim
);

router.post(
  '/claims/:id/resubmit',
  authenticateUser,
  requireAnyPermission('insurance.claims.manage', 'billing.manage'),
  billingController.resubmitClaim
);

// Cashier shifts & reconciliation sign-off
router.get(
  '/shifts',
  authenticateUser,
  requireAnyPermission('finance.shifts.manage', 'finance.approve', 'reports.view', 'billing.manage'),
  billingController.listCashierShifts
);

router.post(
  '/shifts/open',
  authenticateUser,
  requireAnyPermission('finance.shifts.manage', 'finance.payments.collect'),
  billingController.openCashierShift
);

router.post(
  '/shifts/:id/close',
  authenticateUser,
  requireAnyPermission('finance.shifts.manage', 'finance.payments.collect'),
  billingController.closeCashierShift
);

router.post(
  '/shifts/:id/review',
  authenticateUser,
  requireAnyPermission('finance.approve', 'billing.manage'),
  billingController.reviewCashierShift
);

// Inpatient wards, beds, daily bed billing & non-blocking discharge clearance
router.get(
  '/wards-beds',
  authenticateUser,
  requireAnyPermission('visits.view', 'consultations.view', 'finance.invoices.view', 'billing.manage'),
  billingController.listWardsAndBeds
);

router.post(
  '/wards',
  authenticateUser,
  requireAnyPermission('billing.tariffs.manage', 'billing.manage'),
  billingController.createWard
);

router.post(
  '/beds',
  authenticateUser,
  requireAnyPermission('billing.tariffs.manage', 'billing.manage'),
  billingController.createBed
);

router.get(
  '/admissions',
  authenticateUser,
  requireAnyPermission('visits.view', 'consultations.view', 'finance.invoices.view', 'billing.manage'),
  billingController.listAdmissions
);

router.post(
  '/visits/:visitId/admit',
  authenticateUser,
  requireAnyPermission('visits.update', 'consultations.create', 'billing.manage'),
  billingController.admitVisitPatient
);

router.post(
  '/admissions/:id/daily-bed-charge',
  authenticateUser,
  requireAnyPermission('finance.invoices.create', 'billing.manage', 'visits.update', 'nursing.procedures.record'),
  billingController.postDailyBedCharge
);

router.post(
  '/admissions/:id/discharge',
  authenticateUser,
  requireAnyPermission('consultations.create', 'visits.update', 'billing.manage', 'billing.clearance.approve', 'finance.payments.approve'),
  billingController.dischargeAdmission
);

router.post(
  '/admissions/:id/clearance-exception',
  authenticateUser,
  requireAnyPermission('billing.clearance.approve', 'finance.payments.approve'),
  billingController.approveDischargeBillingException
);

// Consolidated visit invoice & configurable authorization policies (Stage P7)
router.post(
  '/visits/:visitId/consolidate-invoice',
  authenticateUser,
  requireAnyPermission('finance.invoices.create', 'billing.manage', 'finance.payments.collect'),
  billingController.consolidateVisitInvoice
);
router.get(
  '/authorization-policies',
  authenticateUser,
  requireAnyPermission('finance.invoices.view', 'billing.manage', 'finance.approve'),
  billingController.listAuthorizationPolicies
);
router.post(
  '/authorization-policies',
  authenticateUser,
  requireAnyPermission('billing.manage', 'finance.approve', 'finance.payments.approve'),
  billingController.upsertAuthorizationPolicy
);

// Financial reconciliation report (extended 6H-D)
router.get(
  '/reconciliation',
  authenticateUser,
  requireAnyPermission('finance.reports.view', 'finance.approve', 'billing.manage'),
  billingController.getReconciliationReport
);

module.exports = router;
