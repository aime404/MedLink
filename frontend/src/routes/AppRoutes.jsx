import { Suspense, lazy } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { getDefaultLandingPath } from '../app/navigation';
import ProtectedRoute from './ProtectedRoute';
import AdminLayout from '../layouts/AdminLayout';
import LoadingSpinner from '../components/common/LoadingSpinner';

// Route-level code splitting (Phase 4H performance optimization)
const LoginPage = lazy(() => import('../pages/LoginPage'));
const ProfilePage = lazy(() => import('../pages/ProfilePage'));
const ForbiddenPage = lazy(() => import('../pages/ForbiddenPage'));
const OverviewPage = lazy(() => import('../pages/OverviewPage'));
const AppointmentsAnalyticsPage = lazy(() => import('../pages/AppointmentsAnalyticsPage'));
const FinancialOverviewPage = lazy(() => import('../pages/FinancialOverviewPage'));
const BedOccupancyPage = lazy(() => import('../pages/BedOccupancyPage'));
const DepartmentsPage = lazy(() => import('../pages/DepartmentsPage'));
const UsersPage = lazy(() => import('../pages/UsersPage'));
const RolesPage = lazy(() => import('../pages/RolesPage'));
const PermissionsPage = lazy(() => import('../pages/PermissionsPage'));
const AuditLogsPage = lazy(() => import('../pages/AuditLogsPage'));
const PatientsPage = lazy(() => import('../pages/PatientsPage'));
const PatientProfilePage = lazy(() => import('../pages/PatientProfilePage'));
const AppointmentsPage = lazy(() => import('../pages/AppointmentsPage'));
const VisitsQueuePage = lazy(() => import('../pages/VisitsQueuePage'));
const VisitDetailsPage = lazy(() => import('../pages/VisitDetailsPage'));
const TriageQueuePage = lazy(() => import('../pages/TriageQueuePage'));
const DoctorWorkstationPage = lazy(() => import('../pages/DoctorWorkstationPage'));
const DoctorConsultationPage = lazy(() => import('../pages/DoctorConsultationPage'));
const PharmacyPage = lazy(() => import('../pages/PharmacyPage'));
const PharmacyPrescriptionPage = lazy(() => import('../pages/PharmacyPrescriptionPage'));
const LaboratoryPage = lazy(() => import('../pages/LaboratoryPage'));
const BloodBankPage = lazy(() => import('../pages/BloodBankPage'));
const CustomerFeedbackPage = lazy(() => import('../pages/CustomerFeedbackPage'));
const DiagnosticOrderPage = lazy(() => import('../pages/DiagnosticOrderPage'));
const BillingPage = lazy(() => import('../pages/BillingPage'));
const InvoiceDetailPage = lazy(() => import('../pages/InvoiceDetailPage'));
const InsurancePage = lazy(() => import('../pages/InsurancePage'));
const FinancialReconciliationPage = lazy(() => import('../pages/FinancialReconciliationPage'));
const FinanceAccountingPage = lazy(() => import('../pages/FinanceAccountingPage'));
const AdmissionsPage = lazy(() => import('../pages/AdmissionsPage'));
const ClinicalOperationsPage = lazy(() => import('../pages/ClinicalOperationsPage'));
const OperationsReportsPage = lazy(() => import('../pages/OperationsReportsPage'));
const FacilityConfigPage = lazy(() => import('../pages/FacilityConfigPage'));
const HrPayrollPage = lazy(() => import('../pages/HrPayrollPage'));
const ProcurementPage = lazy(() => import('../pages/ProcurementPage'));
const Stage5cDashboardsPage = lazy(() => import('../pages/Stage5cDashboardsPage'));
const Stage5dWorkforcePage = lazy(() => import('../pages/Stage5dWorkforcePage'));
const Stage5eHospitalOpsPage = lazy(() => import('../pages/Stage5eHospitalOpsPage'));
const Stage5fNotificationsPage = lazy(() => import('../pages/Stage5fNotificationsPage'));
const PatientPortalPage = lazy(() => import('../pages/PatientPortalPage'));
const RpmClinicianPage = lazy(() => import('../pages/RpmClinicianPage'));
const RequestsRequisitionsPage = lazy(() => import('../pages/RequestsRequisitionsPage'));

function PageFallback({ fullScreen = false }) {
  return (
    <div
      className={
        fullScreen
          ? 'min-h-screen flex items-center justify-center bg-slate-50'
          : 'flex items-center justify-center py-20'
      }
    >
      <LoadingSpinner label="Loading module..." />
    </div>
  );
}

function RootRedirect() {
  const { user, isAuthenticated, hydrating } = useAuth();
  if (hydrating) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <LoadingSpinner label="Loading MEDLINK..." />
      </div>
    );
  }
  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }
  return <Navigate to={getDefaultLandingPath(user)} replace />;
}

export default function AppRoutes() {
  return (
    <Routes>
      <Route
        path="/login"
        element={
          <Suspense fallback={<PageFallback fullScreen />}>
            <LoginPage />
          </Suspense>
        }
      />
      <Route path="/" element={<RootRedirect />} />

      {/* Authenticated application shell */}
      <Route
        element={
          <ProtectedRoute>
            <AdminLayout />
          </ProtectedRoute>
        }
      >
        <Route
          path="/profile"
          element={
            <Suspense fallback={<PageFallback />}>
              <ProfilePage />
            </Suspense>
          }
        />
        <Route
          path="/forbidden"
          element={
            <Suspense fallback={<PageFallback />}>
              <ForbiddenPage />
            </Suspense>
          }
        />

        {/* Milestone 6C Patient Management (live verified APIs) */}
        <Route
          path="/patients"
          element={
            <ProtectedRoute requiredPermissions={['patients.view']}>
              <Suspense fallback={<PageFallback />}>
                <PatientsPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/patients/:id"
          element={
            <ProtectedRoute requiredPermissions={['patients.view']}>
              <Suspense fallback={<PageFallback />}>
                <PatientProfilePage />
              </Suspense>
            </ProtectedRoute>
          }
        />

        {/* Milestone 6E Appointments Management (live verified APIs) */}
        <Route
          path="/appointments"
          element={
            <ProtectedRoute
              anyPermissions={['appointments.view', 'appointments.create', 'appointments.manage']}
            >
              <Suspense fallback={<PageFallback />}>
                <AppointmentsPage />
              </Suspense>
            </ProtectedRoute>
          }
        />

        {/* Milestone 6C Phase B Visits, Queue & Nursing Triage (live verified APIs) */}
        <Route
          path="/visits"
          element={
            <ProtectedRoute
              anyPermissions={['visits.view', 'visits.manage_queue', 'triage.view', 'triage.record']}
            >
              <Suspense fallback={<PageFallback />}>
                <VisitsQueuePage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/visits/:id"
          element={
            <ProtectedRoute
              anyPermissions={['visits.view', 'visits.manage_queue', 'triage.view', 'triage.record']}
            >
              <Suspense fallback={<PageFallback />}>
                <VisitDetailsPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/triage"
          element={
            <ProtectedRoute anyPermissions={['triage.view', 'triage.record']}>
              <Suspense fallback={<PageFallback />}>
                <TriageQueuePage />
              </Suspense>
            </ProtectedRoute>
          }
        />

        {/* Milestone 6C Phase C Doctor Consultation & Clinical Orders (live verified APIs) */}
        <Route
          path="/doctor"
          element={
            <ProtectedRoute anyPermissions={['consultations.create', 'consultations.update']}>
              <Suspense fallback={<PageFallback />}>
                <DoctorWorkstationPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/doctor/visits/:visitId"
          element={
            <ProtectedRoute anyPermissions={['consultations.create', 'consultations.update']}>
              <Suspense fallback={<PageFallback />}>
                <DoctorConsultationPage />
              </Suspense>
            </ProtectedRoute>
          }
        />

        {/* Milestone 6C Pharmacy Management & Medication Dispensing (live verified APIs) */}
        <Route
          path="/pharmacy"
          element={
            <ProtectedRoute requiredPermissions={['pharmacy.view']}>
              <Suspense fallback={<PageFallback />}>
                <PharmacyPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/pharmacy/prescriptions/:id"
          element={
            <ProtectedRoute requiredPermissions={['pharmacy.view']}>
              <Suspense fallback={<PageFallback />}>
                <PharmacyPrescriptionPage />
              </Suspense>
            </ProtectedRoute>
          }
        />

        {/* Milestone 6C Laboratory & Imaging Management (live verified APIs) */}
        <Route
          path="/laboratory"
          element={
            <ProtectedRoute anyPermissions={['lab.view', 'imaging.view']}>
              <Suspense fallback={<PageFallback />}>
                <LaboratoryPage defaultModality="lab" />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/laboratory/orders/:id"
          element={
            <ProtectedRoute requiredPermissions={['lab.view']}>
              <Suspense fallback={<PageFallback />}>
                <DiagnosticOrderPage modality="lab" />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/imaging"
          element={
            <ProtectedRoute requiredPermissions={['imaging.view']}>
              <Suspense fallback={<PageFallback />}>
                <LaboratoryPage defaultModality="imaging" />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/imaging/orders/:id"
          element={
            <ProtectedRoute requiredPermissions={['imaging.view']}>
              <Suspense fallback={<PageFallback />}>
                <DiagnosticOrderPage modality="imaging" />
              </Suspense>
            </ProtectedRoute>
          }
        />

        {/* Milestone 6H Billing, Payments, Insurance & Financial Reconciliation */}
        <Route
          path="/billing"
          element={
            <ProtectedRoute anyPermissions={['finance.invoices.view', 'finance.invoices.create', 'finance.payments.collect', 'billing.manage']}>
              <Suspense fallback={<PageFallback />}>
                <BillingPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/billing/invoices/:id"
          element={
            <ProtectedRoute anyPermissions={['finance.invoices.view', 'finance.payments.collect', 'billing.manage']}>
              <Suspense fallback={<PageFallback />}>
                <InvoiceDetailPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/insurance"
          element={
            <ProtectedRoute anyPermissions={['insurance.view', 'insurance.claims.manage', 'insurance.claims.approve']}>
              <Suspense fallback={<PageFallback />}>
                <InsurancePage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/reconciliation"
          element={
            <ProtectedRoute anyPermissions={['finance.reports.view', 'finance.approve', 'billing.manage']}>
              <Suspense fallback={<PageFallback />}>
                <FinancialReconciliationPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/finance-accounting"
          element={
            <ProtectedRoute anyPermissions={['finance.invoices.view', 'finance.expenses.manage', 'finance.approve', 'finance.reports.view']}>
              <Suspense fallback={<PageFallback />}>
                <FinanceAccountingPage />
              </Suspense>
            </ProtectedRoute>
          }
        />

        {/* Phase 4C Dashboard Analytics (live verified APIs) */}
        <Route
          path="/admin/overview"
          element={
            <ProtectedRoute requireAdmin>
              <Suspense fallback={<PageFallback />}>
                <OverviewPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/appointments"
          element={
            <ProtectedRoute anyPermissions={['reports.view', 'appointments.manage']}>
              <Suspense fallback={<PageFallback />}>
                <AppointmentsAnalyticsPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/finance"
          element={
            <ProtectedRoute anyPermissions={['finance.reports.view', 'finance.approve', 'billing.manage', 'finance.payments.collect']}>
              <Suspense fallback={<PageFallback />}>
                <FinancialOverviewPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/bed-occupancy"
          element={
            <ProtectedRoute anyPermissions={['reports.view', 'admissions.manage']}>
              <Suspense fallback={<PageFallback />}>
                <BedOccupancyPage />
              </Suspense>
            </ProtectedRoute>
          }
        />

        {/* Phase 4D Department Management (live verified APIs) */}
        <Route
          path="/admin/departments"
          element={
            <ProtectedRoute requireAdminOrAnyPermission={['users.view']}>
              <Suspense fallback={<PageFallback />}>
                <DepartmentsPage />
              </Suspense>
            </ProtectedRoute>
          }
        />

        {/* Phase 4E User Management (live verified APIs) */}
        <Route
          path="/admin/users"
          element={
            <ProtectedRoute requiredPermissions={['users.view']}>
              <Suspense fallback={<PageFallback />}>
                <UsersPage />
              </Suspense>
            </ProtectedRoute>
          }
        />

        {/* Phase 4F Roles & Permissions (live verified APIs) */}
        <Route
          path="/admin/roles"
          element={
            <ProtectedRoute requiredPermissions={['roles.manage']}>
              <Suspense fallback={<PageFallback />}>
                <RolesPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/permissions"
          element={
            <ProtectedRoute requiredPermissions={['permissions.manage']}>
              <Suspense fallback={<PageFallback />}>
                <PermissionsPage />
              </Suspense>
            </ProtectedRoute>
          }
        />

        {/* Phase 4G Audit Logs (strictly read-only live verified APIs) */}
        <Route
          path="/admin/audit-logs"
          element={
            <ProtectedRoute requiredPermissions={['audit.view']}>
              <Suspense fallback={<PageFallback />}>
                <AuditLogsPage />
              </Suspense>
            </ProtectedRoute>
          }
        />

        {/* Stage 4 Hospital Operations & Workflow Integration */}
        <Route
          path="/admissions"
          element={
            <ProtectedRoute anyPermissions={['admissions.view', 'admissions.create', 'admissions.update', 'admissions.manage']}>
              <Suspense fallback={<PageFallback />}>
                <AdmissionsPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/clinical-ops"
          element={
            <ProtectedRoute anyPermissions={['referrals.view', 'referrals.manage', 'consents.manage', 'incidents.report', 'incidents.investigate', 'certificates.issue']}>
              <Suspense fallback={<PageFallback />}>
                <ClinicalOperationsPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/operations-reports"
          element={
            <ProtectedRoute anyPermissions={['reports.view', 'hmis.view']}>
              <Suspense fallback={<PageFallback />}>
                <OperationsReportsPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/operations/reports"
          element={
            <ProtectedRoute anyPermissions={['reports.view', 'hmis.view']}>
              <Suspense fallback={<PageFallback />}>
                <OperationsReportsPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/facility-config"
          element={
            <ProtectedRoute anyPermissions={['facility.manage', 'admissions.manage', 'pharmacy.stock.manage']}>
              <Suspense fallback={<PageFallback />}>
                <FacilityConfigPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/hr-payroll"
          element={
            <ProtectedRoute anyPermissions={['hr.staff.view', 'hr.staff.manage', 'hr.self.view', 'payroll.view']}>
              <Suspense fallback={<PageFallback />}>
                <HrPayrollPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/operations-analytics"
          element={
            <ProtectedRoute anyPermissions={['hr.staff.view', 'payroll.view', 'procurement.view', 'finance.view', 'inventory.view']}>
              <Suspense fallback={<PageFallback />}>
                <Stage5cDashboardsPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/workforce"
          element={
            <ProtectedRoute anyPermissions={['hr.shifts.view', 'hr.shifts.manage', 'hr.staff.view', 'hr.self.view']}>
              <Suspense fallback={<PageFallback />}>
                <Stage5dWorkforcePage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/hospital-control"
          element={
            <ProtectedRoute anyPermissions={['ops.overview.view', 'ops.department.manage', 'ops.alerts.manage']}>
              <Suspense fallback={<PageFallback />}>
                <Stage5eHospitalOpsPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/notifications"
          element={
            <ProtectedRoute>
              <Suspense fallback={<PageFallback />}>
                <Stage5fNotificationsPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/patient-portal"
          element={
            <ProtectedRoute anyPermissions={['portal.self.view']}>
              <Suspense fallback={<PageFallback />}>
                <PatientPortalPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/rpm"
          element={
            <ProtectedRoute anyPermissions={['rpm.enrollments.view', 'rpm.readings.view']}>
              <Suspense fallback={<PageFallback />}>
                <RpmClinicianPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/requests-requisitions"
          element={
            <ProtectedRoute anyPermissions={['requests.view', 'requests.create', 'requests.approve', 'requests.fulfill']}>
              <Suspense fallback={<PageFallback />}>
                <RequestsRequisitionsPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/procurement"
          element={
            <ProtectedRoute anyPermissions={['procurement.view', 'procurement.create', 'procurement.approve', 'procurement.receive']}>
              <Suspense fallback={<PageFallback />}>
                <ProcurementPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/blood-bank"
          element={
            <ProtectedRoute anyPermissions={['bloodbank.view', 'bloodbank.manage', 'bloodbank.approve', 'bloodbank.request']}>
              <Suspense fallback={<PageFallback />}>
                <BloodBankPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/customer-feedback"
          element={
            <ProtectedRoute anyPermissions={['support.feedback.manage']}>
              <Suspense fallback={<PageFallback />}>
                <CustomerFeedbackPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
      </Route>

      <Route path="*" element={<RootRedirect />} />
    </Routes>
  );
}
