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
    guard: { anyPermissions: ['reports.view', 'finance.approve', 'billing.manage'] },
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
    label: 'Financial Overview',
    path: '/admin/finance',
    icon: Wallet,
    section: 'Analytics',
    implemented: true,
    scheduledPhase: 'Phase 4C',
    guard: { requiredPermissions: ['reports.view', 'billing.manage'] },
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
