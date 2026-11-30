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
} from 'lucide-react';
import { canAccessGuard } from '../utils/permissions.js';

/**
 * Declarative role-aware navigation mapped strictly to verified Milestone 3 backend guards.
 * No fake modules or invented permission codes.
 */
export const NAVIGATION_ITEMS = [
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
  const permitted = getPermittedNavigation(user);
  const firstImplemented = permitted.find((item) => item.implemented);
  return firstImplemented ? firstImplemented.path : '/profile';
}
