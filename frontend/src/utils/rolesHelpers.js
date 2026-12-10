export const ROLE_NAME_REGEX = /^[a-z0-9][a-z0-9_\- ]{1,49}$/;

export const ROLE_CATEGORY_LABELS = {
  system: 'System',
  executive: 'Executive',
  clinical: 'Clinical',
  finance: 'Finance',
  hr: 'Human Resources',
  inventory: 'Inventory & Stores',
  assets: 'Assets & Engineering',
  admin_ops: 'Admin & Operations',
  audit: 'Audit & Compliance',
  portal: 'Patient & Portal',
};

export function validateRoleNameInput(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    return 'Role name is required.';
  }
  if (trimmed.length < 2 || trimmed.length > 50) {
    return 'Role name must be between 2 and 50 characters.';
  }
  const normalized = trimmed.toLowerCase();
  if (!ROLE_NAME_REGEX.test(normalized)) {
    return 'Use only letters, numbers, spaces, hyphens, or underscores, starting with a letter or number.';
  }
  return null;
}

export function getRoleClassification(role) {
  if (!role) return 'custom';
  if (
    role.role_classification === 'protected_system' ||
    role.role_classification === 'editable_template' ||
    role.role_classification === 'custom'
  ) {
    return role.role_classification;
  }
  if (role.is_protected) return 'protected_system';
  if (role.is_template) return 'editable_template';
  return 'custom';
}

export function getRoleBadgeProps(role) {
  const classification = getRoleClassification(role);
  if (classification === 'protected_system') {
    return { label: 'Protected System', tone: 'indigo' };
  }
  if (classification === 'editable_template') {
    return { label: 'Editable Template', tone: 'amber' };
  }
  return { label: 'Custom Role', tone: 'blue' };
}

export function canRenameRoleInternalName(role) {
  return getRoleClassification(role) === 'custom';
}

export function canEditRoleMetadata(role) {
  return getRoleClassification(role) !== 'protected_system';
}

export function canDeleteRole(role) {
  return getRoleClassification(role) === 'custom' && Number(role?.user_count || 0) === 0;
}

export function formatRoleCategory(category) {
  if (!category) return '—';
  return ROLE_CATEGORY_LABELS[category] || category;
}

export function filterRoles(roles = [], { search = '', typeFilter = 'all', categoryFilter = 'all' } = {}) {
  const q = String(search || '').trim().toLowerCase();

  return roles.filter((role) => {
    const classification = getRoleClassification(role);

    if (typeFilter === 'protected_system' || typeFilter === 'system') {
      if (classification !== 'protected_system') return false;
    } else if (typeFilter === 'editable_template') {
      if (classification !== 'editable_template') return false;
    } else if (typeFilter === 'custom') {
      if (classification !== 'custom') return false;
    }

    if (categoryFilter && categoryFilter !== 'all') {
      if ((role.role_category || '') !== categoryFilter) return false;
    }

    if (q) {
      const nameMatch = String(role.name || '').toLowerCase().includes(q);
      const displayMatch = String(role.display_name || '').toLowerCase().includes(q);
      const categoryMatch = formatRoleCategory(role.role_category).toLowerCase().includes(q);
      if (!nameMatch && !displayMatch && !categoryMatch) return false;
    }

    return true;
  });
}

export function computeRoleStats(roles = []) {
  let protectedCount = 0;
  let templateCount = 0;
  let customCount = 0;
  let totalAssignments = 0;

  for (const role of roles) {
    const classification = getRoleClassification(role);
    if (classification === 'protected_system') {
      protectedCount += 1;
    } else if (classification === 'editable_template') {
      templateCount += 1;
    } else {
      customCount += 1;
    }
    totalAssignments += Number(role.user_count || 0);
  }

  return {
    total: roles.length,
    protectedCount,
    templateCount,
    customCount,
    totalAssignments,
  };
}

export const ACTION_LABELS = {
  view: { label: 'View', tone: 'slate' },
  create: { label: 'Create', tone: 'blue' },
  update: { label: 'Edit', tone: 'amber' },
  manage: { label: 'Manage', tone: 'indigo' },
  record: { label: 'Record', tone: 'blue' },
  dispense: { label: 'Dispense', tone: 'emerald' },
  verify: { label: 'Verify', tone: 'indigo' },
  release: { label: 'Release', tone: 'emerald' },
  approve: { label: 'Approve', tone: 'indigo' },
  export: { label: 'Print / Export', tone: 'slate' },
  issue: { label: 'Issue Stock', tone: 'blue' },
  cancel: { label: 'Cancel / Void', tone: 'danger' },
  deactivate: { label: 'Deactivate', tone: 'danger' },
};

export function getPermissionActionBadge(permOrCode) {
  const actionCode =
    (typeof permOrCode === 'string'
      ? permOrCode
      : permOrCode?.action_code || String(permOrCode?.permission_code || '').split('.').pop()
    )?.toLowerCase() || '';
  return ACTION_LABELS[actionCode] || { label: actionCode || 'Action', tone: 'slate' };
}

export function formatAssignmentScope(assignment) {
  if (!assignment) return 'Unassigned (Pending Facility)';
  const sType = assignment.scope_type || 'unassigned';
  if (sType === 'org_wide') {
    return 'Organization-Wide';
  }
  if (sType === 'facility') {
    return assignment.facility_name
      ? `Facility: ${assignment.facility_name}`
      : assignment.facility_id
      ? `Facility #${assignment.facility_id}`
      : 'Facility (Unresolved)';
  }
  if (sType === 'department') {
    const deptLabel =
      assignment.assignment_department_name ||
      assignment.department_name ||
      (assignment.assignment_department_id || assignment.department_id
        ? `Dept #${assignment.assignment_department_id || assignment.department_id}`
        : 'Unselected');
    const facLabel = assignment.assignment_facility_name || assignment.facility_name;
    return facLabel ? `${deptLabel} (${facLabel})` : `Dept: ${deptLabel}`;
  }
  return 'Unassigned (Pending Facility)';
}

export function formatRoleScope(role, facilities = []) {
  if (!role) return 'System Catalogue';
  const classification = getRoleClassification(role);
  if (role.facility_id !== null && role.facility_id !== undefined) {
    const matched = facilities.find((f) => Number(f.id) === Number(role.facility_id));
    return matched ? `Facility: ${matched.name}` : `Facility #${role.facility_id}`;
  }
  if (classification === 'custom') {
    return 'Unassigned (Pending Facility)';
  }
  return 'System Catalogue';
}

export function getAssignmentStatusBadge(assignment) {
  if (!assignment) return { label: 'Unknown', tone: 'inactive' };
  if (assignment.status === 'inactive' || assignment.is_active === false || assignment.assignment_is_active === false) {
    return { label: 'Inactive', tone: 'inactive' };
  }
  const nowMs = Date.now();
  const startMs = assignment.starts_at ? new Date(assignment.starts_at).getTime() : null;
  const expMs = assignment.expires_at ? new Date(assignment.expires_at).getTime() : null;
  if (expMs && expMs <= nowMs) {
    return { label: 'Expired', tone: 'danger' };
  }
  if (startMs && startMs > nowMs) {
    return { label: 'Scheduled', tone: 'amber' };
  }
  return { label: 'Active', tone: 'active' };
}
