import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  canDeleteRole,
  canEditRoleMetadata,
  canRenameRoleInternalName,
  computeRoleStats,
  filterRoles,
  formatAssignmentScope,
  formatRoleCategory,
  formatRoleScope,
  getAssignmentStatusBadge,
  getPermissionActionBadge,
  getRoleBadgeProps,
  getRoleClassification,
  validateRoleNameInput,
} from '../src/utils/rolesHelpers.js';

const SAMPLE_ROLES = [
  {
    id: 1,
    name: 'admin',
    display_name: 'System Administrator',
    role_category: 'system',
    role_classification: 'protected_system',
    is_protected: true,
    is_template: false,
    user_count: 1,
    permission_count: 11,
  },
  {
    id: 49,
    name: 'managing_director',
    display_name: 'Managing Director',
    role_category: 'executive',
    role_classification: 'protected_system',
    is_protected: true,
    is_template: false,
    user_count: 0,
    permission_count: 0,
  },
  {
    id: 59,
    name: 'accountant',
    display_name: 'Accountant',
    role_category: 'finance',
    role_classification: 'editable_template',
    is_protected: false,
    is_template: true,
    user_count: 0,
    permission_count: 0,
  },
  {
    id: 74,
    name: 'triage_lead',
    display_name: 'Triage Lead',
    role_category: 'clinical',
    role_classification: 'custom',
    is_protected: false,
    is_template: false,
    user_count: 0,
    permission_count: 2,
  },
  {
    id: 75,
    name: 'clinic_cashier_shift_b',
    display_name: 'Shift B Cashier',
    role_category: 'finance',
    role_classification: 'custom',
    is_protected: false,
    is_template: false,
    user_count: 2,
    permission_count: 1,
  },
];

describe('rolesHelpers — Phase A 3-tier role governance UI helpers', () => {
  it('classifies protected system roles, editable templates, and custom roles accurately', () => {
    assert.equal(getRoleClassification(SAMPLE_ROLES[0]), 'protected_system');
    assert.equal(getRoleClassification(SAMPLE_ROLES[2]), 'editable_template');
    assert.equal(getRoleClassification(SAMPLE_ROLES[3]), 'custom');

    assert.deepEqual(getRoleBadgeProps(SAMPLE_ROLES[0]), {
      label: 'Protected System',
      tone: 'indigo',
    });
    assert.deepEqual(getRoleBadgeProps(SAMPLE_ROLES[2]), {
      label: 'Editable Template',
      tone: 'amber',
    });
    assert.deepEqual(getRoleBadgeProps(SAMPLE_ROLES[3]), {
      label: 'Custom Role',
      tone: 'blue',
    });
  });

  it('enforces UI action permissions (rename key, edit metadata, delete) per tier and user_count', () => {
    // Protected system
    assert.equal(canEditRoleMetadata(SAMPLE_ROLES[1]), false);
    assert.equal(canRenameRoleInternalName(SAMPLE_ROLES[1]), false);
    assert.equal(canDeleteRole(SAMPLE_ROLES[1]), false);

    // Editable template: display label editable, key immutable, never deletable
    assert.equal(canEditRoleMetadata(SAMPLE_ROLES[2]), true);
    assert.equal(canRenameRoleInternalName(SAMPLE_ROLES[2]), false);
    assert.equal(canDeleteRole(SAMPLE_ROLES[2]), false);

    // Custom role unused vs in use
    assert.equal(canEditRoleMetadata(SAMPLE_ROLES[3]), true);
    assert.equal(canRenameRoleInternalName(SAMPLE_ROLES[3]), true);
    assert.equal(canDeleteRole(SAMPLE_ROLES[3]), true);
    assert.equal(canDeleteRole(SAMPLE_ROLES[4]), false);
  });

  it('filters roles by tier, category, and search query across name and display_name', () => {
    assert.equal(filterRoles(SAMPLE_ROLES, { typeFilter: 'protected_system' }).length, 2);
    assert.equal(filterRoles(SAMPLE_ROLES, { typeFilter: 'editable_template' }).length, 1);
    assert.equal(filterRoles(SAMPLE_ROLES, { typeFilter: 'custom' }).length, 2);
    assert.equal(filterRoles(SAMPLE_ROLES, { categoryFilter: 'finance' }).length, 2);
    assert.equal(filterRoles(SAMPLE_ROLES, { search: 'Triage' }).length, 1);
    assert.equal(filterRoles(SAMPLE_ROLES, { search: 'managing_director' }).length, 1);
  });

  it('computes KPI stats and formats categories and role name validation', () => {
    assert.deepEqual(computeRoleStats(SAMPLE_ROLES), {
      total: 5,
      protectedCount: 2,
      templateCount: 1,
      customCount: 2,
      totalAssignments: 3,
    });

    assert.equal(formatRoleCategory('inventory'), 'Inventory & Stores');
    assert.equal(formatRoleCategory(null), '—');
    assert.equal(validateRoleNameInput('ward_supervisor'), null);
    assert.ok(validateRoleNameInput('a'));
    assert.ok(validateRoleNameInput('bad@role'));
  });

  it('formats permission action badges, scoped assignments, and validity statuses', () => {
    assert.deepEqual(getPermissionActionBadge({ permission_code: 'finance.approve', action_code: 'approve' }), {
      label: 'Approve',
      tone: 'indigo',
    });
    assert.deepEqual(getPermissionActionBadge({ permission_code: 'lab.export' }), {
      label: 'Print / Export',
      tone: 'slate',
    });

    assert.equal(
      formatAssignmentScope({ scope_type: 'department', department_name: 'Pediatrics', facility_name: 'Central Clinic' }),
      'Pediatrics (Central Clinic)'
    );
    assert.equal(
      formatAssignmentScope({ scope_type: 'facility', facility_name: 'Facility A' }),
      'Facility: Facility A'
    );
    assert.equal(formatAssignmentScope({ scope_type: 'org_wide' }), 'Organization-Wide');
    assert.equal(formatAssignmentScope({ scope_type: 'unassigned' }), 'Unassigned (Pending Facility)');

    assert.equal(formatRoleScope({ role_classification: 'custom', facility_id: null }), 'Unassigned (Pending Facility)');
    assert.equal(
      formatRoleScope({ role_classification: 'custom', facility_id: 2 }, [{ id: 2, name: 'Clinic B' }]),
      'Facility: Clinic B'
    );
    assert.equal(formatRoleScope({ role_classification: 'protected_system', facility_id: null }), 'System Catalogue');

    assert.deepEqual(getAssignmentStatusBadge({ is_active: false }), { label: 'Inactive', tone: 'inactive' });
    assert.deepEqual(
      getAssignmentStatusBadge({ is_active: true, expires_at: '2020-01-01T00:00:00Z' }),
      { label: 'Expired', tone: 'danger' }
    );
    assert.deepEqual(
      getAssignmentStatusBadge({ is_active: true, starts_at: '2099-01-01T00:00:00Z' }),
      { label: 'Scheduled', tone: 'amber' }
    );
    assert.deepEqual(getAssignmentStatusBadge({ is_active: true }), { label: 'Active', tone: 'active' });
  });
});
