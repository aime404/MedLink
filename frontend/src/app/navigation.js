import {
  LayoutDashboard,
  CalendarClock,
  Wallet,
  BedDouble,
  Users,
  ShieldCheck,
  KeyRound,
  Building2,
  FileSearch,
  UserCircle,
  HeartHandshake,
  ClipboardList,
  CalendarPlus,
  HeartPulse,
  Stethoscope,
  Pill,
  FlaskConical,
  ScanLine,
  Receipt,
  Scale,
  GitFork,
  BarChart3,
  Activity,
  Bell,
} from 'lucide-react';
import { canAccessGuard } from '../utils/permissions.js';

/**
 * Declarative role-aware navigation mapped strictly to verified Milestone 3 backend guards.
 * No fake modules or invented permission codes.
 */
export const NAVIGATION_ITEMS = [
  {
    key: 'patients',
    label: 'Patient Management',
    path: '/patients',
    icon: HeartHandshake,
    section: 'Clinical Operations',
    implemented: true,
    scheduledPhase: 'Milestone 6C',
    guard: { requiredPermissions: ['patients.view'] },
  },
  {
    key: 'appointments-desk',
    label: 'Appointments',
    path: '/appointments',
    icon: CalendarPlus,
    section: 'Clinical Operations',
    implemented: true,
    scheduledPhase: 'Milestone 6E',
    guard: { anyPermissions: ['appointments.view', 'appointments.create', 'appointments.manage'] },
  },
  {
    key: 'visits',
    label: 'Visits & Queue',
    path: '/visits',
    icon: ClipboardList,
    section: 'Clinical Operations',
    implemented: true,
    scheduledPhase: 'Milestone 6C',
    guard: { anyPermissions: ['visits.view', 'visits.manage_queue', 'triage.view', 'triage.record'] },
  },
  {
    key: 'triage',
    label: 'Nursing Triage',
    path: '/triage',
    icon: HeartPulse,
    section: 'Clinical Operations',
    implemented: true,
    scheduledPhase: 'Milestone 6C',
    guard: { anyPermissions: ['triage.view', 'triage.record'] },
  },
  {
    key: 'doctor',
    label: 'Doctor Queue',
    path: '/doctor',
    icon: Stethoscope,
    section: 'Clinical Operations',
    implemented: true,
    scheduledPhase: 'Milestone 6C',
    guard: { anyPermissions: ['consultations.create', 'consultations.update'] },
  },
  {
    key: 'pharmacy',
    label: 'Pharmacy',
    path: '/pharmacy',
    icon: Pill,
    section: 'Clinical Operations',
    implemented: true,
    scheduledPhase: 'Milestone 6C',
    guard: { requiredPermissions: ['pharmacy.view'] },
  },
  {
    key: 'laboratory',
    label: 'Laboratory',
    path: '/laboratory',
    icon: FlaskConical,
    section: 'Clinical Operations',
    implemented: true,
    scheduledPhase: 'Milestone 6C',
    guard: { requiredPermissions: ['lab.view'] },
  },
  {
    key: 'imaging',
    label: 'Imaging & Radiology',
    path: '/imaging',
    icon: ScanLine,
    section: 'Clinical Operations',
    implemented: true,
    scheduledPhase: 'Milestone 6C',
    guard: { requiredPermissions: ['imaging.view'] },
  },
  {
    key: 'admissions',
    label: 'Inpatient & Wards',
    path: '/admissions',
    icon: BedDouble,
    section: 'Clinical Operations',
    implemented: true,
    scheduledPhase: 'Stage 4',
    guard: { anyPermissions: ['admissions.view', 'admissions.create', 'admissions.update', 'admissions.manage'] },
  },
  {
    key: 'clinical-ops',
    label: 'Referrals, Consent & Incidents',
    path: '/clinical-ops',
    icon: GitFork,
    section: 'Clinical Operations',
    implemented: true,
    scheduledPhase: 'Stage 4',
    guard: { anyPermissions: ['referrals.view', 'referrals.manage', 'consents.manage', 'incidents.report', 'incidents.investigate', 'certificates.issue'] },
  },
  {
    key: 'billing',
    label: 'Billing & Cashier',
    path: '/billing',
    icon: Receipt,
    section: 'Finance & Insurance',
    implemented: true,
    scheduledPhase: 'Milestone 6H',
    guard: { anyPermissions: ['finance.invoices.view', 'finance.invoices.create', 'finance.payments.collect', 'billing.manage'] },
  },
  {
    key: 'insurance',
    label: 'Insurance & Claims',
    path: '/insurance',
    icon: ShieldCheck,
    section: 'Finance & Insurance',
    implemented: true,
    scheduledPhase: 'Milestone 6H',
    guard: { anyPermissions: ['insurance.view', 'insurance.claims.manage', 'insurance.claims.approve'] },
  },
  {
    key: 'reconciliation',
    label: 'Financial Reconciliation',
    path: '/reconciliation',
    icon: Scale,
    section: 'Finance & Insurance',
    implemented: true,
    scheduledPhase: 'Milestone 6H',
    guard: { anyPermissions: ['finance.reports.view', 'finance.approve', 'billing.manage'] },
  },
  {
    key: 'finance-accounting',
    label: 'General Ledger & AP',
    path: '/finance-accounting',
    icon: Wallet,
    section: 'Finance & Insurance',
    implemented: true,
    scheduledPhase: 'Finance Completion',
    guard: { anyPermissions: ['finance.invoices.view', 'finance.expenses.manage', 'finance.approve', 'finance.reports.view'] },
  },
  {
    key: 'hr-payroll',
    label: 'HR & Payroll',
    path: '/hr-payroll',
    icon: Users,
    section: 'Operations & Support',
    implemented: true,
    scheduledPhase: 'Stage 5A',
    guard: { anyPermissions: ['hr.staff.view', 'hr.staff.manage', 'hr.self.view', 'payroll.view'] },
  },
  {
    key: 'procurement',
    label: 'Procurement & GRN',
    path: '/procurement',
    icon: ClipboardList,
    section: 'Operations & Support',
    implemented: true,
    scheduledPhase: 'Stage 5A',
    guard: { anyPermissions: ['procurement.view', 'procurement.create', 'procurement.approve', 'procurement.receive'] },
  },
  {
    key: 'overview',
    label: 'Overview',
    path: '/admin/overview',
    icon: LayoutDashboard,
    section: 'Analytics',
    implemented: true,
    scheduledPhase: 'Phase 4C',
    guard: { requireAdmin: true },
  },
  {
    key: 'appointments',
    label: 'Appointments Analytics',
    path: '/admin/appointments',
    icon: CalendarClock,
    section: 'Analytics',
    implemented: true,
    scheduledPhase: 'Phase 4C',
    guard: { anyPermissions: ['reports.view', 'appointments.manage'] },
  },
  {
    key: 'finance',
    label: 'Management Finance',
    path: '/admin/finance',
    icon: Wallet,
    section: 'Analytics',
    implemented: true,
    scheduledPhase: 'Stage 10',
    guard: { anyPermissions: ['finance.reports.view', 'finance.approve', 'billing.manage', 'finance.payments.collect'] },
  },
  {
    key: 'bed-occupancy',
    label: 'Bed Occupancy',
    path: '/admin/bed-occupancy',
    icon: BedDouble,
    section: 'Analytics',
    implemented: true,
    scheduledPhase: 'Phase 4C',
    guard: { anyPermissions: ['reports.view', 'admissions.manage'] },
  },
  {
    key: 'operations-reports',
    label: 'Operations Reports',
    path: '/operations-reports',
    icon: BarChart3,
    section: 'Analytics',
    implemented: true,
    scheduledPhase: 'Stage 11',
    guard: { anyPermissions: ['reports.view', 'hmis.view'] },
  },
  {
    key: 'operations-analytics',
    label: 'HR, Payroll & Supply Analytics',
    path: '/operations-analytics',
    icon: BarChart3,
    section: 'Analytics',
    implemented: true,
    scheduledPhase: 'Stage 5C',
    guard: { anyPermissions: ['hr.staff.view', 'payroll.view', 'procurement.view', 'finance.view', 'inventory.view'] },
  },
  {
    key: 'workforce-management',
    label: 'Workforce & Shifts',
    path: '/workforce',
    icon: CalendarClock,
    section: 'Operations',
    implemented: true,
    scheduledPhase: 'Stage 5D',
    guard: { anyPermissions: ['hr.shifts.view', 'hr.shifts.manage', 'hr.staff.view', 'hr.self.view'] },
  },
  {
    key: 'hospital-operations-control',
    label: 'Operations Control',
    path: '/hospital-control',
    icon: Activity,
    section: 'Operations',
    implemented: true,
    scheduledPhase: 'Stage 5E',
    guard: { anyPermissions: ['ops.overview.view', 'ops.department.manage', 'ops.alerts.manage'] },
  },
  {
    key: 'notifications-automation',
    label: 'Notifications & Jobs',
    path: '/notifications',
    icon: Bell,
    section: 'Operations',
    implemented: true,
    scheduledPhase: 'Stage 5F',
    guard: {},
  },
  {
    key: 'patient-portal',
    label: 'Patient Portal',
    path: '/patient-portal',
    icon: UserCircle,
    section: 'Portal',
    implemented: true,
    scheduledPhase: 'Module 1B',
    guard: { anyPermissions: ['portal.self.view'] },
  },
  {
    key: 'departments',
    label: 'Departments',
    path: '/admin/departments',
    icon: Building2,
    section: 'Administration',
    implemented: true,
    scheduledPhase: 'Phase 4D',
    guard: { requireAdminOrAnyPermission: ['users.view'] },
  },
  {
    key: 'facility-config',
    label: 'Facility & Ward Setup',
    path: '/facility-config',
    icon: Building2,
    section: 'Administration',
    implemented: true,
    scheduledPhase: 'Stage 5',
    guard: { anyPermissions: ['facility.manage', 'admissions.manage', 'pharmacy.stock.manage'] },
  },
  {
    key: 'users',
    label: 'User Management',
    path: '/admin/users',
    icon: Users,
    section: 'Administration',
    implemented: true,
    scheduledPhase: 'Phase 4E',
    guard: { requiredPermissions: ['users.view'] },
  },
  {
    key: 'roles',
    label: 'Role Management',
    path: '/admin/roles',
    icon: ShieldCheck,
    section: 'Administration',
    implemented: true,
    scheduledPhase: 'Phase 4F',
    guard: { requiredPermissions: ['roles.manage'] },
  },
  {
    key: 'permissions',
    label: 'Permissions',
    path: '/admin/permissions',
    icon: KeyRound,
    section: 'Administration',
    implemented: true,
    scheduledPhase: 'Phase 4F',
    guard: { requiredPermissions: ['permissions.manage'] },
  },
  {
    key: 'audit-logs',
    label: 'Audit Logs',
    path: '/admin/audit-logs',
    icon: FileSearch,
    section: 'Administration',
    implemented: true,
    scheduledPhase: 'Phase 4G',
    guard: { requiredPermissions: ['audit.view'] },
  },
  {
    key: 'profile',
    label: 'My Profile',
    path: '/profile',
    icon: UserCircle,
    section: 'Account',
    implemented: true,
    scheduledPhase: 'Phase 4B',
    guard: {},
  },
];

export function getPermittedNavigation(user) {
  if (!user) {
    return [];
  }
  return NAVIGATION_ITEMS.filter((item) => canAccessGuard(user, item.guard));
}

/**
 * Selects the first permitted *implemented* destination for any authenticated role.
 * In Phase 4B, /profile is the first fully implemented destination for all roles.
 */
export function getDefaultLandingPath(user) {
  if (
    canAccessGuard(user, { requiredPermissions: ['pharmacy.view'] }) &&
    !canAccessGuard(user, { requiredPermissions: ['patients.create'] }) &&
    !canAccessGuard(user, { requiredPermissions: ['consultations.create'] })
  ) {
    return '/pharmacy';
  }
  if (
    canAccessGuard(user, { requiredPermissions: ['lab.view'] }) &&
    !canAccessGuard(user, { requiredPermissions: ['patients.create'] }) &&
    !canAccessGuard(user, { requiredPermissions: ['consultations.create'] })
  ) {
    return '/laboratory';
  }
  if (
    canAccessGuard(user, { requiredPermissions: ['imaging.view'] }) &&
    !canAccessGuard(user, { requiredPermissions: ['patients.create'] }) &&
    !canAccessGuard(user, { requiredPermissions: ['consultations.create'] })
  ) {
    return '/imaging';
  }
  const permitted = getPermittedNavigation(user);
  const firstImplemented = permitted.find((item) => item.implemented);
  return firstImplemented ? firstImplemented.path : '/profile';
}
