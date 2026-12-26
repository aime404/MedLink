const bcrypt = require('bcryptjs');

const CANONICAL_PERMISSIONS = [
  { id: 1, permission_code: 'users.view', permission_name: 'View Users', module_name: 'Administration' },
  { id: 2, permission_code: 'users.create', permission_name: 'Create Users', module_name: 'Administration' },
  { id: 3, permission_code: 'users.update', permission_name: 'Update Users', module_name: 'Administration' },
  { id: 4, permission_code: 'users.deactivate', permission_name: 'Deactivate Users', module_name: 'Administration' },
  { id: 5, permission_code: 'roles.manage', permission_name: 'Manage Roles', module_name: 'Administration' },
  { id: 6, permission_code: 'permissions.manage', permission_name: 'Manage Permissions', module_name: 'Administration' },
  { id: 7, permission_code: 'audit.view', permission_name: 'View Audit Logs', module_name: 'Administration' },
  { id: 8, permission_code: 'reports.view', permission_name: 'View Reports', module_name: 'Analytics' },
  { id: 9, permission_code: 'appointments.manage', permission_name: 'Manage Appointments', module_name: 'Appointments' },
  { id: 10, permission_code: 'billing.manage', permission_name: 'Manage Billing', module_name: 'Billing' },
  { id: 11, permission_code: 'admissions.manage', permission_name: 'Manage Admissions', module_name: 'Inpatient' },
  { id: 12, permission_code: 'patients.view', permission_name: 'View Patients', module_name: 'Patients' },
  { id: 13, permission_code: 'patients.create', permission_name: 'Register Patients', module_name: 'Patients' },
  { id: 14, permission_code: 'patients.update', permission_name: 'Update Patients', module_name: 'Patients' },
  { id: 15, permission_code: 'visits.view', permission_name: 'View Visits & Queues', module_name: 'Visits' },
  { id: 16, permission_code: 'visits.create', permission_name: 'Open Patient Visits', module_name: 'Visits' },
  { id: 17, permission_code: 'visits.manage_queue', permission_name: 'Manage Reception Queue', module_name: 'Visits' },
  { id: 18, permission_code: 'triage.view', permission_name: 'View Nursing Triage', module_name: 'Triage' },
  { id: 19, permission_code: 'triage.record', permission_name: 'Record Nursing Triage', module_name: 'Triage' },
  { id: 20, permission_code: 'consultations.view', permission_name: 'View Consultations', module_name: 'Consultations' },
  { id: 21, permission_code: 'consultations.create', permission_name: 'Create Consultations', module_name: 'Consultations' },
  { id: 22, permission_code: 'consultations.update', permission_name: 'Update & Complete Consultations', module_name: 'Consultations' },
  { id: 23, permission_code: 'prescriptions.create', permission_name: 'Create Prescriptions', module_name: 'Pharmacy' },
  { id: 24, permission_code: 'orders.create', permission_name: 'Create Lab & Imaging Orders', module_name: 'Clinical Orders' },
  { id: 25, permission_code: 'pharmacy.view', permission_name: 'View Pharmacy Queue & Dispensing', module_name: 'Pharmacy' },
  { id: 26, permission_code: 'pharmacy.dispense', permission_name: 'Dispense Prescribed Medications', module_name: 'Pharmacy' },
  { id: 27, permission_code: 'lab.view', permission_name: 'View Laboratory Queue & Results', module_name: 'Laboratory' },
  { id: 28, permission_code: 'lab.specimen', permission_name: 'Manage Laboratory Specimens', module_name: 'Laboratory' },
  { id: 29, permission_code: 'lab.result', permission_name: 'Enter Laboratory Results', module_name: 'Laboratory' },
  { id: 30, permission_code: 'lab.verify', permission_name: 'Verify Laboratory Results', module_name: 'Laboratory' },
  { id: 31, permission_code: 'lab.release', permission_name: 'Release Laboratory Results', module_name: 'Laboratory' },
  { id: 32, permission_code: 'imaging.view', permission_name: 'View Imaging Queue & Reports', module_name: 'Imaging' },
  { id: 33, permission_code: 'imaging.report', permission_name: 'Manage Imaging Schedule & Draft Reports', module_name: 'Imaging' },
  { id: 34, permission_code: 'imaging.verify', permission_name: 'Verify & Release Imaging Reports', module_name: 'Imaging' },
  { id: 37, permission_code: 'appointments.view', permission_name: 'View Appointments Schedule', module_name: 'Appointments' },
  { id: 38, permission_code: 'appointments.create', permission_name: 'Create Appointments', module_name: 'Appointments' },
  { id: 39, permission_code: 'appointments.update', permission_name: 'Update Appointments', module_name: 'Appointments' },
  { id: 40, permission_code: 'appointments.cancel', permission_name: 'Cancel Appointments', module_name: 'Appointments' },
  { id: 41, permission_code: 'lab.cancel', permission_name: 'Cancel Laboratory Orders', module_name: 'Laboratory' },
  { id: 42, permission_code: 'finance.invoices.view', permission_name: 'View Invoices', module_name: 'Finance' },
  { id: 43, permission_code: 'finance.invoices.create', permission_name: 'Create Invoices', module_name: 'Finance' },
  { id: 44, permission_code: 'finance.payments.collect', permission_name: 'Collect Payments', module_name: 'Finance' },
  { id: 45, permission_code: 'finance.approve', permission_name: 'Approve Financial Adjustments & Reversals', module_name: 'Finance' },
  { id: 70, permission_code: 'finance.payments.approve', permission_name: 'Verify & Approve Payments', module_name: 'Finance' },
  { id: 71, permission_code: 'finance.cashier_shifts.exceptional_signoff', permission_name: 'Exceptional Cashier Shift Sign-Off', module_name: 'Finance' },
  { id: 46, permission_code: 'finance.export', permission_name: 'Export Financial Data', module_name: 'Finance' },
  { id: 47, permission_code: 'insurance.view', permission_name: 'View Insurance & Claims', module_name: 'Insurance' },
  { id: 48, permission_code: 'insurance.claims.manage', permission_name: 'Manage Insurance Claims & Policies', module_name: 'Insurance' },
  { id: 49, permission_code: 'insurance.claims.approve', permission_name: 'Approve Insurance Claims', module_name: 'Insurance' },
  { id: 50, permission_code: 'billing.tariffs.manage', permission_name: 'Manage Service Catalogue & Tariffs', module_name: 'Finance' },
  { id: 51, permission_code: 'finance.shifts.manage', permission_name: 'Manage Cashier Shifts & Closing', module_name: 'Finance' },
  { id: 52, permission_code: 'finance.refunds.manage', permission_name: 'Process Patient Refunds & Advances', module_name: 'Finance' },
  { id: 53, permission_code: 'billing.clearance.approve', permission_name: 'Approve Discharge Billing Exceptions', module_name: 'Finance' },
  { id: 54, permission_code: 'nursing.procedures.record', permission_name: 'Record Billable Nursing Procedures', module_name: 'Clinical Care' },
  { id: 55, permission_code: 'patients.insurance.manage', permission_name: 'Manage Patient Insurance Registration', module_name: 'Patients' },
];

const SYSTEM_ROLES = [
  { id: 1, name: 'admin', display_name: 'System Administrator', description: 'Full platform administrator', role_category: 'system', is_system: 1, facility_id: null },
  { id: 2, name: 'receptionist', display_name: 'Receptionist', role_category: 'admin_ops', is_system: 1, facility_id: null },
  { id: 3, name: 'nurse', display_name: 'Nurse', role_category: 'clinical', is_system: 1, facility_id: null },
  { id: 4, name: 'doctor', display_name: 'Doctor', role_category: 'clinical', is_system: 1, facility_id: null },
  { id: 5, name: 'lab', display_name: 'Lab Technician', role_category: 'clinical', is_system: 1, facility_id: null },
  { id: 6, name: 'imaging', display_name: 'Imaging / Radiology Staff', role_category: 'clinical', is_system: 1, facility_id: null },
  { id: 7, name: 'pharmacist', display_name: 'Pharmacist', role_category: 'clinical', is_system: 1, facility_id: null },
  { id: 8, name: 'cashier', display_name: 'Cashier', role_category: 'finance', is_system: 1, facility_id: null },
  // 6 OD-1 additional protected roles
  { id: 49, name: 'managing_director', display_name: 'Managing Director', role_category: 'executive', is_system: 1, facility_id: null },
  { id: 50, name: 'clinical_director', display_name: 'Clinical Director', role_category: 'clinical', is_system: 1, facility_id: null },
  { id: 51, name: 'director_of_finance', display_name: 'Director of Finance', role_category: 'finance', is_system: 1, facility_id: null },
  { id: 52, name: 'auditor', display_name: 'Internal Auditor', role_category: 'audit', is_system: 1, facility_id: null },
  { id: 53, name: 'patient', display_name: 'Patient', role_category: 'portal', is_system: 1, facility_id: null },
  { id: 54, name: 'guardian', display_name: 'Guardian / Caregiver', role_category: 'portal', is_system: 1, facility_id: null },
  // 19 OD-1 editable system role templates
  { id: 55, name: 'board_member', display_name: 'Board Member', role_category: 'executive', is_system: 0, facility_id: null },
  { id: 56, name: 'department_head', display_name: 'Department Head', role_category: 'clinical', is_system: 0, facility_id: null },
  { id: 57, name: 'ward_staff', display_name: 'Ward Staff', role_category: 'clinical', is_system: 0, facility_id: null },
  { id: 58, name: 'blood_bank_staff', display_name: 'Blood Bank Staff', role_category: 'clinical', is_system: 0, facility_id: null },
  { id: 59, name: 'accountant', display_name: 'Accountant', role_category: 'finance', is_system: 0, facility_id: null },
  { id: 60, name: 'hr_officer', display_name: 'HR Officer', role_category: 'hr', is_system: 0, facility_id: null },
  { id: 61, name: 'hr_manager', display_name: 'HR Manager', role_category: 'hr', is_system: 0, facility_id: null },
  { id: 62, name: 'inventory_manager', display_name: 'Inventory Manager', role_category: 'inventory', is_system: 0, facility_id: null },
  { id: 63, name: 'main_storekeeper', display_name: 'Main Storekeeper', role_category: 'inventory', is_system: 0, facility_id: null },
  { id: 64, name: 'clinical_storekeeper', display_name: 'Clinical Storekeeper', role_category: 'inventory', is_system: 0, facility_id: null },
  { id: 65, name: 'procurement_officer', display_name: 'Procurement Officer', role_category: 'inventory', is_system: 0, facility_id: null },
  { id: 66, name: 'asset_officer', display_name: 'Asset Officer', role_category: 'assets', is_system: 0, facility_id: null },
  { id: 67, name: 'biomedical_engineer', display_name: 'Biomedical Engineer', role_category: 'assets', is_system: 0, facility_id: null },
  { id: 68, name: 'maintenance_supervisor', display_name: 'Maintenance Supervisor', role_category: 'assets', is_system: 0, facility_id: null },
  { id: 69, name: 'it_officer', display_name: 'IT Officer', role_category: 'system', is_system: 0, facility_id: null },
  { id: 70, name: 'records_officer', display_name: 'Records Officer', role_category: 'admin_ops', is_system: 0, facility_id: null },
  { id: 71, name: 'insurance_officer', display_name: 'Insurance Officer', role_category: 'finance', is_system: 0, facility_id: null },
  { id: 72, name: 'customer_care_officer', display_name: 'Customer Care Officer', role_category: 'admin_ops', is_system: 0, facility_id: null },
  { id: 73, name: 'hmis_officer', display_name: 'HMIS Officer', role_category: 'admin_ops', is_system: 0, facility_id: null },
];

function likeMatches(haystack, pattern) {
  if (haystack === null || haystack === undefined) return false;
  // Convert SQL LIKE pattern with ESCAPE '\' into RegExp
  let regexStr = '^';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '\\' && i + 1 < pattern.length) {
      i += 1;
      regexStr += pattern[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    } else if (ch === '%') {
      regexStr += '.*';
    } else if (ch === '_') {
      regexStr += '.';
    } else {
      regexStr += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  regexStr += '$';
  return new RegExp(regexStr, 'is').test(String(haystack));
}

function cloneState(state) {
  return JSON.parse(JSON.stringify(state));
}

function createMockDatabase() {
  const adminHash = bcrypt.hashSync('AdminTest123', 4);
  const staffHash = bcrypt.hashSync('StaffTest123', 4);

  let state = {
    nextIds: {
      users: 10,
      roles: 74,
      user_roles: 100,
      departments: 3,
      audit_logs: 1,
      appointments: 3,
      patients: 2,
      patient_emergency_contacts: 2,
      visits: 2,
      visit_queues: 2,
      triage: 1,
      consultations: 1,
      consultation_amendments: 1,
      prescriptions: 1,
      prescription_dispensations: 1,
      service_orders: 1,
      lab_specimens: 1,
      diagnostic_reports: 1,
      insurers: 1,
      patient_insurances: 1,
      invoices: 2,
      invoice_items: 1,
      invoice_adjustments: 1,
      payments: 2,
      insurance_claims: 1,
      billing_events: 1,
      insurance_plans: 1,
      insurance_coverage_rules: 1,
      visit_insurance_snapshots: 1,
      cashier_shifts: 1,
      patient_deposits: 1,
      refund_requests: 1,
      user_mfa_credentials: 1,
      user_mfa_recovery_codes: 1,
      mfa_challenges: 1,
      wards: 1,
      beds: 1,
      admissions: 1,
      admission_requests: 1,
      bed_transfers: 1,
      inpatient_notes: 1,
      nursing_assessments: 1,
      medication_administrations: 1,
      diagnostic_report_amendments: 1,
      drug_stock_movements: 1,
      prescription_substitutions: 1,
      transfers: 1,
      patient_consents: 1,
      clinical_incidents: 1,
    },
    users: [
      {
        id: 1,
        full_name: 'Primary Admin',
        email: 'admin@stmichel.rw',
        password_hash: adminHash,
        department_id: 1,
        license_no: null,
        signature_image: null,
        stamp_image: null,
        is_active: 1,
        created_at: '2026-12-01T08:00:00.000Z',
      },
      {
        id: 2,
        full_name: 'Secondary Admin',
        email: 'admin2@stmichel.rw',
        password_hash: adminHash,
        department_id: 1,
        license_no: null,
        signature_image: null,
        stamp_image: null,
        is_active: 1,
        created_at: '2026-12-01T08:05:00.000Z',
      },
      {
        id: 3,
        full_name: 'HR Clerk',
        email: 'hr@stmichel.rw',
        password_hash: staffHash,
        department_id: 1,
        license_no: null,
        signature_image: null,
        stamp_image: null,
        is_active: 1,
        created_at: '2026-12-01T08:10:00.000Z',
      },
      {
        id: 4,
        full_name: 'Doctor User',
        email: 'doctor@stmichel.rw',
        password_hash: staffHash,
        department_id: 2,
        license_no: 'RW-MD-001',
        signature_image: null,
        stamp_image: null,
        is_active: 1,
        created_at: '2026-12-01T08:15:00.000Z',
      },
      {
        id: 5,
        full_name: 'Inactive User',
        email: 'inactive@stmichel.rw',
        password_hash: staffHash,
        department_id: 2,
        license_no: null,
        signature_image: null,
        stamp_image: null,
        is_active: 0,
        created_at: '2026-12-01T08:20:00.000Z',
      },
    ],
    roles: SYSTEM_ROLES.map((r) => ({ ...r })),
    user_roles: [
      { id: 1, user_id: 1, role_id: 1, scope_type: 'unassigned', facility_id: null, department_id: null, is_active: 1, starts_at: null, expires_at: null },
      { id: 2, user_id: 2, role_id: 1, scope_type: 'unassigned', facility_id: null, department_id: null, is_active: 1, starts_at: null, expires_at: null },
      { id: 3, user_id: 3, role_id: 2, scope_type: 'unassigned', facility_id: null, department_id: null, is_active: 1, starts_at: null, expires_at: null },
      { id: 4, user_id: 4, role_id: 4, scope_type: 'unassigned', facility_id: null, department_id: null, is_active: 1, starts_at: null, expires_at: null },
      { id: 5, user_id: 5, role_id: 4, scope_type: 'unassigned', facility_id: null, department_id: null, is_active: 1, starts_at: null, expires_at: null },
    ],
    sod_conflict_rules: [
      { id: 1, rule_code: 'SOD_6D_AUDITOR_ACCOUNTANT', rule_type: 'static_role_pair', left_role_id: 52, right_role_id: 59, enforcement_mode: 'block', is_active: 1 },
      { id: 2, rule_code: 'SOD_6D_PROCUREMENT_MAIN_STORE', rule_type: 'static_role_pair', left_role_id: 65, right_role_id: 63, enforcement_mode: 'block', is_active: 1 },
      { id: 3, rule_code: 'SOD_6D_HR_PREP_APPROVE', rule_type: 'static_role_pair', left_role_id: 60, right_role_id: 61, enforcement_mode: 'block', is_active: 1 },
    ],
    permissions: CANONICAL_PERMISSIONS.map((p) => ({
      ...p,
      description: `${p.permission_name} description`,
      created_at: '2026-12-01T08:00:00.000Z',
    })),
    role_permissions: CANONICAL_PERMISSIONS.map((p) => ({ role_id: 1, permission_id: p.id })),
    departments: [
      { id: 1, name: 'Administration', type: 'admin', is_active: 1 },
      { id: 2, name: 'OPD_50%', type: 'clinical', is_active: 1 },
    ],
    facilities: [],
    audit_logs: [],
    appointments: [
      { id: 1, appointment_no: 'APT-BASE-0001', patient_id: 1, department_id: 2, doctor_id: 4, service_id: null, appointment_date: '2026-12-06', appointment_time: null, status: 'completed', reason: null, notes: null, cancellation_reason: null, facility_id: null, created_by: 1, updated_by: 1, created_at: '2026-12-06T09:00:00.000Z', updated_at: null },
      { id: 2, appointment_no: 'APT-BASE-0002', patient_id: 1, department_id: 2, doctor_id: 4, service_id: null, appointment_date: '2026-12-06', appointment_time: null, status: 'scheduled', reason: null, notes: null, cancellation_reason: null, facility_id: null, created_by: 1, updated_by: 1, created_at: '2026-12-06T09:30:00.000Z', updated_at: null },
    ],
    wards: [{ id: 1, ward_name: 'General Ward', ward_type: 'general', department_id: 2, is_active: 1 }],
    beds: [
      { id: 1, ward_id: 1, bed_number: 'B-01', status: 'occupied' },
      { id: 2, ward_id: 1, bed_number: 'B-02', status: 'available' },
    ],
    admissions: [{ id: 1, patient_id: 1, bed_id: 1, status: 'admitted', admitted_at: '2026-12-06T09:45:00.000Z' }],
    patients: [
      {
        id: 1,
        patient_no: 'PAT-DEMO-0001',
        full_name: 'Aline Mukamana',
        sex: 'F',
        date_of_birth: '1991-04-12',
        national_id: '1199170012345001',
        phone: '+250788100101',
        district: 'Gasabo',
        sector: 'Remera',
        cell: 'Rukiri I',
        village: 'Amahoro',
        nationality_group: 'RWANDAN',
        in_catchment_area: 1,
        blood_group: 'O+',
        allergies: 'Penicillin',
        chronic_diseases: null,
        qr_token: 'demo_qr_1',
        created_by: 1,
        created_at: '2026-12-06T08:00:00.000Z',
        registered_facility_id: null,
      },
    ],
    patient_emergency_contacts: [
      {
        id: 1,
        patient_id: 1,
        full_name: 'Emmanuel Habimana',
        relationship: 'Spouse',
        phone: '+250788100199',
        alt_phone: null,
        address: 'Gasabo, Remera',
        is_primary: 1,
        notes: 'Primary next-of-kin',
        created_by: 1,
        created_at: '2026-12-06T08:00:00.000Z',
        updated_at: null,
      },
    ],
    visits: [
      {
        id: 1,
        patient_no: 'VST-2026-0001',
        visit_no: 'VST-2026-0001',
        patient_id: 1,
        patient_insurance_id: null,
        service_id: null,
        payer_type: 'self_pay',
        visit_type: 'OPD',
        is_new_case: 1,
        status: 'completed',
        admitted_by: null,
        admitted_at: null,
        bed_no: null,
        discharge_status: 'recovered',
        discharged_at: '2026-12-06T12:00:00.000Z',
        reopened_count: 0,
        created_by: 1,
        created_at: '2026-12-06T09:00:00.000Z',
        facility_id: null,
      },
    ],
    visit_queues: [
      {
        id: 1,
        visit_id: 1,
        patient_id: 1,
        appointment_id: 1,
        department_id: 2,
        assigned_doctor_id: 4,
        handoff_notes: null,
        assigned_by: 1,
        assigned_at: '2026-12-06T09:00:00.000Z',
        visit_source: 'appointment',
        queue_number: 'Q-261206-0001',
        queue_status: 'completed',
        checked_in_at: '2026-12-06T09:00:00.000Z',
        triage_started_at: '2026-12-06T09:05:00.000Z',
        triaged_at: '2026-12-06T09:10:00.000Z',
        received_by_doctor_at: null,
        updated_by: 1,
        created_at: '2026-12-06T09:00:00.000Z',
      },
    ],
    invoices: [
      { id: 1, invoice_no: 'INV-2026-0001', visit_id: 1, patient_id: 1, payer_type: 'shared_payment', patient_insurance_id: null, insurer_id: null, subtotal_amount: 10000, discount_amount: 0, adjustment_amount: 0, total_amount: 10000, patient_amount: 2000, insurance_amount: 8000, status: 'partial', due_date: null, issued_by: 1, issued_at: '2026-12-06T10:00:00.000Z', created_by: 1, created_at: '2026-12-06T10:00:00.000Z' },
    ],
    invoice_items: [],
    invoice_adjustments: [],
    payments: [
      { id: 1, invoice_id: 1, payment_type: 'patient', claim_id: null, payer_name: 'Aline Mukamana', amount: 2000, method: 'cash', payment_reference: null, notes: null, client_request_id: null, receipt_no: 'RCP-2026-0001', status: 'recorded', received_by: 1, paid_at: '2026-12-06T11:00:00.000Z', reversed_by: null, reversed_at: null, reversal_reason: null },
    ],
    tariff_groups: [
      { id: 1, code: 'RAMA_MMI', name: 'RAMA, MMI, MIS/UR' },
      { id: 2, code: 'PRIVATE', name: 'Private insurance & non-insured Rwandans' },
      { id: 3, code: 'EAST_AFRICA', name: 'East Africa' },
      { id: 4, code: 'AFRICANS', name: 'Other African countries' },
      { id: 5, code: 'WORLD', name: 'Rest of the world' },
    ],
    insurers: [],
    insurance_plans: [],
    insurance_coverage_rules: [],
    visit_insurance_snapshots: [],
    insurance_claims: [],
    billing_events: [],
    cashier_shifts: [],
    patient_deposits: [],
    refund_requests: [],
    user_mfa_credentials: [],
    user_mfa_recovery_codes: [],
    mfa_challenges: [],
    user_sessions: [],
    wards: [],
    beds: [],
    admissions: [],
    triage: [],
    consultations: [],
    consultation_amendments: [],
    consultation_diagnoses: [],
    diagnoses: [
      { id: 1, name: 'Uncomplicated Malaria [DEMO DATA]', category: 'Parasitic', icd11_code: null, hmis_group: 'Malaria', is_active: 1 },
      { id: 2, name: 'Essential Hypertension [DEMO DATA]', category: 'Cardiovascular', icd11_code: null, hmis_group: 'NCD', is_active: 1 },
    ],
    drugs: [
      { id: 1, code: 'DEMO-PARA-500', name: 'Paracetamol 500mg Tablet [DEMO DATA]', unit: 'Tablet', unit_price: 100, stock_qty: 500 },
      { id: 2, code: 'DEMO-AMOX-500', name: 'Amoxicillin 500mg Capsule [DEMO DATA]', unit: 'Capsule', unit_price: 250, stock_qty: 300 },
    ],
    services: [
      { id: 1, rhic_code: 'DEMO-LAB-FBC', ichi_code: null, speciality: 'Hematology', name: 'Full Blood Count (FBC) [DEMO DATA]', service_type: 'lab' },
      { id: 2, rhic_code: 'DEMO-IMG-CXR', ichi_code: null, speciality: 'Radiology', name: 'Chest X-Ray [DEMO DATA]', service_type: 'imaging' },
    ],
    service_prices: [],
    prescriptions: [],
    prescription_dispensations: [],
    service_orders: [],
    lab_specimens: [],
    diagnostic_reports: [],
    patient_insurances: [],
    patient_documents: [],
    revoked_tokens: [],
    wards: [],
    beds: [],
    admissions: [],
    admission_requests: [],
    bed_transfers: [],
    inpatient_notes: [],
    nursing_assessments: [],
    medication_administrations: [],
    diagnostic_report_amendments: [],
    drug_stock_movements: [],
    prescription_substitutions: [],
    transfers: [],
    patient_consents: [],
    clinical_incidents: [],
  };

  function runQuery(targetState, rawSql, params = []) {
    const sql = rawSql.replace(/\s+/g, ' ').trim();

    // 1. Auth / User lookup by email
    if (sql.includes('FROM users WHERE LOWER(email) = ?')) {
      const email = String(params[0]).toLowerCase();
      return [targetState.users.filter((u) => u.email.toLowerCase() === email).slice(0, 1)];
    }

    // 2. loadAuthenticatedUser user query
    if (sql.includes('FROM users u LEFT JOIN departments d ON d.id = u.department_id WHERE u.id = ?')) {
      const uid = Number(params[0]);
      const u = targetState.users.find((x) => x.id === uid);
      if (!u) return [[]];
      const dept = targetState.departments.find((d) => d.id === u.department_id);
      return [[{ ...u, department_name: dept ? dept.name : null }]];
    }

    // 3. getUserById query
    if (sql.includes('d.type AS department_type') && sql.includes('WHERE u.id = ?')) {
      const uid = Number(params[0]);
      const u = targetState.users.find((x) => x.id === uid);
      if (!u) return [[]];
      const dept = targetState.departments.find((d) => d.id === u.department_id);
      return [[{ ...u, department_name: dept ? dept.name : null, department_type: dept ? dept.type : null }]];
    }

    // 4. User roles / actor role names & assignments
    if (sql.includes('SELECT ur.id AS assignment_id, ur.role_id')) {
      const uid = Number(params[0]);
      return [
        targetState.user_roles
          .filter((ur) => ur.user_id === uid)
          .map((ur, idx) => {
            const r = targetState.roles.find((x) => x.id === ur.role_id);
            const f = targetState.facilities.find((x) => x.id === ur.facility_id);
            const d = targetState.departments.find((x) => x.id === ur.department_id);
            const gb = targetState.users.find((x) => x.id === ur.granted_by);
            const rb = targetState.users.find((x) => x.id === ur.revoked_by);
            return {
              assignment_id: ur.id ?? idx + 1,
              role_id: ur.role_id,
              role_name: r ? r.name : '',
              role_display_name: r?.display_name || null,
              role_category: r?.role_category || null,
              facility_id: ur.facility_id ?? null,
              facility_name: f ? f.name : null,
              department_id: ur.department_id ?? null,
              department_name: d ? d.name : null,
              scope_type: ur.scope_type || 'unassigned',
              is_active: ur.is_active !== undefined ? ur.is_active : 1,
              starts_at: ur.starts_at || null,
              expires_at: ur.expires_at || null,
              granted_by: ur.granted_by ?? null,
              granted_by_name: gb ? gb.full_name : null,
              created_at: ur.created_at || '2026-12-01T08:00:00.000Z',
              revoked_by: ur.revoked_by ?? null,
              revoked_by_name: rb ? rb.full_name : null,
              revoked_at: ur.revoked_at || null,
            };
          }),
      ];
    }

    if (sql.includes('SELECT LOWER(r.name) AS role_name FROM user_roles ur')) {
      const uid = Number(params[0]);
      const rows = targetState.user_roles
        .filter((ur) => ur.user_id === uid)
        .map((ur) => targetState.roles.find((r) => r.id === ur.role_id))
        .filter(Boolean)
        .map((r) => ({ role_name: r.name.toLowerCase() }));
      return [rows];
    }

    if (sql.includes('SELECT ur.id AS assignment_id, r.id, r.name') || sql.includes('SELECT r.id, r.name FROM user_roles ur INNER JOIN roles r')) {
      const uid = Number(params[0]);
      const nowMs = Date.now();
      const rows = targetState.user_roles
        .filter((ur) => {
          if (ur.user_id !== uid) return false;
          if (ur.is_active !== undefined && Number(ur.is_active) !== 1) return false;
          if (ur.starts_at && new Date(ur.starts_at).getTime() > nowMs) return false;
          if (ur.expires_at && new Date(ur.expires_at).getTime() <= nowMs) return false;
          return true;
        })
        .map((ur, idx) => {
          const r = targetState.roles.find((x) => x.id === ur.role_id);
          const f = targetState.facilities.find((x) => x.id === ur.facility_id);
          const d = targetState.departments.find((x) => x.id === ur.department_id);
          if (!r) return null;
          return {
            assignment_id: ur.id ?? idx + 1,
            id: r.id,
            name: r.name,
            facility_id: ur.facility_id ?? null,
            facility_name: f ? f.name : null,
            department_id: ur.department_id ?? null,
            assignment_department_name: d ? d.name : null,
            scope_type: ur.scope_type || 'unassigned',
            is_active: 1,
            starts_at: ur.starts_at || null,
            expires_at: ur.expires_at || null,
          };
        })
        .filter(Boolean)
        .sort((a, b) => a.id - b.id);
      return [rows];
    }

    // 5. User permissions (auth / getUserById / role_permissions actor locks)
    if (sql.includes('FROM user_roles ur') && sql.includes('p.permission_code')) {
      const uid = Number(params[0]);
      const nowMs = Date.now();
      const effectiveUrs = targetState.user_roles.filter((ur) => {
        if (ur.user_id !== uid) return false;
        if (ur.is_active !== undefined && Number(ur.is_active) !== 1) return false;
        if (ur.starts_at && new Date(ur.starts_at).getTime() > nowMs) return false;
        if (ur.expires_at && new Date(ur.expires_at).getTime() <= nowMs) return false;
        return true;
      });
      const rows = [];
      const seenAuthPairs = new Set();
      for (const ur of effectiveUrs) {
        const r = targetState.roles.find((x) => x.id === ur.role_id);
        for (const rp of targetState.role_permissions) {
          if (rp.role_id !== ur.role_id) continue;
          const p = targetState.permissions.find((x) => x.id === rp.permission_id);
          if (!p) continue;
          const pairKey = `${ur.role_id}:${p.permission_code}`;
          if (seenAuthPairs.has(pairKey)) continue;
          seenAuthPairs.add(pairKey);
          rows.push({
            role_id: ur.role_id,
            via_role_id: ur.role_id,
            via_role_name: r ? r.name : '',
            permission_code: p.permission_code,
            permission_name: p.permission_name || p.permission_code,
            module_name: p.module_name || 'General',
            action_code: p.action_code || null,
            default_scope: p.default_scope || null,
          });
        }
      }
      rows.sort((a, b) => a.permission_code.localeCompare(b.permission_code));
      return [rows];
    }

    // 6. Stage 2B/2C Narrow Role, User, UserRole, and RolePermission locking queries
    if (sql.includes("SELECT id, name FROM roles WHERE name = 'admin' FOR UPDATE")) {
      return [targetState.roles.filter((r) => r.name.toLowerCase() === 'admin').map((r) => ({ id: r.id, name: r.name }))];
    }
    if (sql.includes('SELECT user_id FROM user_roles WHERE role_id = ?')) {
      const rid = Number(params[0]);
      return [
        targetState.user_roles
          .filter((ur) => ur.role_id === rid && (ur.is_active === undefined || Number(ur.is_active) === 1))
          .slice()
          .sort((a, b) => a.user_id - b.user_id)
          .map((ur) => ({ user_id: ur.user_id })),
      ];
    }
    if (sql.includes('SELECT id, name FROM roles ORDER BY id ASC FOR UPDATE')) {
      return [targetState.roles.slice().sort((a, b) => a.id - b.id).map((r) => ({ id: r.id, name: r.name }))];
    }
    if (sql.includes('SELECT id, is_active FROM users WHERE id = ?')) {
      const uid = Number(params[0]);
      return [targetState.users.filter((u) => u.id === uid).map((u) => ({ id: u.id, is_active: u.is_active }))];
    }
    if (sql.includes('FROM users WHERE id IN (')) {
      const hasAdminSub = sql.includes('OR id IN (SELECT ur.user_id FROM user_roles ur WHERE ur.role_id = ?)');
      const idParams = hasAdminSub ? params.slice(0, -1).map(Number) : params.map(Number);
      const explicitSet = new Set(idParams);
      const adminUserIds = hasAdminSub
        ? new Set(
            targetState.user_roles
              .filter((ur) => ur.role_id === Number(params[params.length - 1]))
              .map((ur) => ur.user_id)
          )
        : new Set();
      return [
        targetState.users
          .filter((u) => explicitSet.has(u.id) || adminUserIds.has(u.id))
          .sort((a, b) => a.id - b.id),
      ];
    }
    if (sql.includes('FROM user_roles ur') && sql.includes('WHERE ur.user_id IN (')) {
      const uidSet = new Set(params.map(Number));
      return [
        targetState.user_roles
          .filter((ur) => uidSet.has(ur.user_id))
          .slice()
          .sort((a, b) => a.user_id - b.user_id || a.role_id - b.role_id)
          .map((ur, idx) => ({
            id: ur.id ?? idx + 1,
            user_id: ur.user_id,
            role_id: ur.role_id,
            facility_id: ur.facility_id ?? null,
            department_id: ur.department_id ?? null,
            scope_type: ur.scope_type || 'unassigned',
            is_active: ur.is_active !== undefined ? ur.is_active : 1,
            starts_at: ur.starts_at || null,
            expires_at: ur.expires_at || null,
          })),
      ];
    }
    if (sql.includes('SELECT ur.role_id, r.name FROM user_roles ur INNER JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ?')) {
      const uid = Number(params[0]);
      return [
        targetState.user_roles
          .filter((ur) => ur.user_id === uid)
          .map((ur) => {
            const role = targetState.roles.find((r) => r.id === ur.role_id);
            return { role_id: ur.role_id, name: role ? role.name : '' };
          })
          .sort((a, b) => a.role_id - b.role_id),
      ];
    }
    if (sql.includes('SELECT ur.role_id FROM user_roles ur WHERE ur.user_id = ?')) {
      const uid = Number(params[0]);
      return [
        targetState.user_roles
          .filter((ur) => ur.user_id === uid)
          .slice()
          .sort((a, b) => a.role_id - b.role_id)
          .map((ur) => ({ role_id: ur.role_id })),
      ];
    }
    if (sql.includes('SELECT id, LOWER(name) AS role_name FROM roles WHERE id IN (')) {
      const ids = new Set(params.map(Number));
      return [
        targetState.roles
          .filter((r) => ids.has(r.id))
          .map((r) => ({ id: r.id, role_name: r.name.toLowerCase() })),
      ];
    }
    if (sql.includes('SELECT rp.role_id, rp.permission_id, p.permission_code FROM role_permissions rp INNER JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id IN (')) {
      const ridSet = new Set(params.map(Number));
      return [
        targetState.role_permissions
          .filter((rp) => ridSet.has(rp.role_id))
          .map((rp) => {
            const perm = targetState.permissions.find((p) => p.id === rp.permission_id);
            return {
              role_id: rp.role_id,
              permission_id: rp.permission_id,
              permission_code: perm ? perm.permission_code : '',
            };
          })
          .sort((a, b) => a.role_id - b.role_id || a.permission_id - b.permission_id),
      ];
    }
    if (sql.includes('SELECT rp.role_id, rp.permission_id FROM role_permissions rp WHERE rp.role_id IN (')) {
      const ridSet = new Set(params.map(Number));
      return [
        targetState.role_permissions
          .filter((rp) => ridSet.has(rp.role_id))
          .slice()
          .sort((a, b) => a.role_id - b.role_id || a.permission_id - b.permission_id)
          .map((rp) => ({ role_id: rp.role_id, permission_id: rp.permission_id })),
      ];
    }
    if (sql.includes('SELECT rp.permission_id FROM role_permissions rp WHERE rp.role_id = ?')) {
      const rid = Number(params[0]);
      return [
        targetState.role_permissions
          .filter((rp) => rp.role_id === rid)
          .slice()
          .sort((a, b) => a.permission_id - b.permission_id)
          .map((rp) => ({ permission_id: rp.permission_id })),
      ];
    }
    if (sql.includes('SELECT id, permission_code FROM permissions WHERE id IN (')) {
      const ids = new Set(params.map(Number));
      return [
        targetState.permissions
          .filter((p) => ids.has(p.id))
          .map((p) => ({ id: p.id, permission_code: p.permission_code })),
      ];
    }
    if (sql.includes('SELECT ur.user_id, ur.role_id, r.name AS role_name FROM user_roles ur')) {
      const hasAdminOr = sql.includes('OR ur.role_id = ?');
      const uidParams = hasAdminOr ? params.slice(0, -1).map(Number) : params.map(Number);
      const uidSet = new Set(uidParams);
      const adminRid = hasAdminOr ? Number(params[params.length - 1]) : null;
      return [
        targetState.user_roles
          .filter((ur) => uidSet.has(ur.user_id) || (adminRid !== null && ur.role_id === adminRid))
          .slice()
          .sort((a, b) => a.user_id - b.user_id || a.role_id - b.role_id)
          .map((ur) => {
            const r = targetState.roles.find((x) => x.id === ur.role_id);
            return { user_id: ur.user_id, role_id: ur.role_id, role_name: r ? r.name : '' };
          }),
      ];
    }
    if (sql.includes('SELECT ur.role_id, LOWER(r.name) AS role_name FROM user_roles ur')) {
      const uid = Number(params[0]);
      return [
        targetState.user_roles
          .filter((ur) => ur.user_id === uid)
          .slice()
          .sort((a, b) => a.role_id - b.role_id)
          .map((ur) => {
            const r = targetState.roles.find((x) => x.id === ur.role_id);
            return { role_id: ur.role_id, role_name: r ? r.name.toLowerCase() : '' };
          }),
      ];
    }
    if (sql.includes('SELECT rp.role_id, rp.permission_id, p.permission_code FROM role_permissions rp')) {
      const ridSet = new Set(params.map(Number));
      return [
        targetState.role_permissions
          .filter((rp) => ridSet.has(rp.role_id))
          .slice()
          .sort((a, b) => a.role_id - b.role_id || a.permission_id - b.permission_id)
          .map((rp) => {
            const p = targetState.permissions.find((x) => x.id === rp.permission_id);
            return {
              role_id: rp.role_id,
              permission_id: rp.permission_id,
              permission_code: p ? p.permission_code : '',
            };
          }),
      ];
    }
    if (sql.includes("SELECT id FROM roles WHERE LOWER(name) = 'admin' FOR UPDATE")) {
      return [targetState.roles.filter((r) => r.name.toLowerCase() === 'admin').map((r) => ({ id: r.id }))];
    }
    if (sql.includes('SELECT u.id FROM users u INNER JOIN user_roles ur ON ur.user_id = u.id WHERE ur.role_id = ? AND u.is_active = 1')) {
      const adminRoleId = Number(params[0]);
      const adminUserIds = new Set(targetState.user_roles.filter((ur) => ur.role_id === adminRoleId).map((ur) => ur.user_id));
      const rows = targetState.users
        .filter((u) => adminUserIds.has(u.id) && Number(u.is_active) === 1)
        .sort((a, b) => a.id - b.id)
        .map((u) => ({ id: u.id }));
      return [rows];
    }
    if (sql.includes('FROM users WHERE id = ? FOR UPDATE') || sql.includes('SELECT id, email FROM users WHERE id = ? FOR UPDATE')) {
      const uid = Number(params[0]);
      return [targetState.users.filter((u) => u.id === uid)];
    }

    // 7. Users list & count
    if (sql.startsWith('SELECT COUNT(*) AS total FROM users u')) {
      let list = [...targetState.users];
      let idx = 0;
      if (sql.includes('u.full_name LIKE ?')) {
        const pat = params[idx];
        idx += 3;
        list = list.filter((u) => likeMatches(u.full_name, pat) || likeMatches(u.email, pat) || likeMatches(u.license_no, pat));
      }
      if (sql.includes('urf.role_id = ?')) {
        const rid = Number(params[idx++]);
        const uids = new Set(targetState.user_roles.filter((ur) => ur.role_id === rid).map((ur) => ur.user_id));
        list = list.filter((u) => uids.has(u.id));
      }
      if (sql.includes('u.department_id = ?')) {
        const did = Number(params[idx++]);
        list = list.filter((u) => u.department_id === did);
      }
      if (sql.includes('u.is_active = ?')) {
        const act = Number(params[idx++]);
        list = list.filter((u) => Number(u.is_active) === act);
      }
      return [[{ total: list.length }]];
    }

    if (sql.includes('GROUP_CONCAT(DISTINCT CONCAT(r.id') && sql.includes('FROM users u')) {
      let list = [...targetState.users];
      let idx = 0;
      if (sql.includes('u.full_name LIKE ?')) {
        const pat = params[idx];
        idx += 3;
        list = list.filter((u) => likeMatches(u.full_name, pat) || likeMatches(u.email, pat) || likeMatches(u.license_no, pat));
      }
      if (sql.includes('urf.role_id = ?')) {
        const rid = Number(params[idx++]);
        const uids = new Set(targetState.user_roles.filter((ur) => ur.role_id === rid).map((ur) => ur.user_id));
        list = list.filter((u) => uids.has(u.id));
      }
      if (sql.includes('u.department_id = ?')) {
        const did = Number(params[idx++]);
        list = list.filter((u) => u.department_id === did);
      }
      if (sql.includes('u.is_active = ?')) {
        const act = Number(params[idx++]);
        list = list.filter((u) => Number(u.is_active) === act);
      }
      const rows = list.map((u) => {
        const dept = targetState.departments.find((d) => d.id === u.department_id);
        const rPairs = targetState.user_roles
          .filter((ur) => ur.user_id === u.id)
          .map((ur) => targetState.roles.find((r) => r.id === ur.role_id))
          .filter(Boolean)
          .sort((a, b) => a.id - b.id)
          .map((r) => `${r.id}:${r.name}`)
          .join('|');
        return { ...u, department_name: dept ? dept.name : null, role_pairs: rPairs || null };
      });
      return [rows];
    }

    // 8. User mutations
    if (sql.startsWith('SELECT id FROM users WHERE LOWER(email) = LOWER(?) AND id <> ?')) {
      const email = String(params[0]).toLowerCase();
      const uid = Number(params[1]);
      return [targetState.users.filter((u) => u.email.toLowerCase() === email && u.id !== uid)];
    }
    if (sql.startsWith('SELECT id FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1')) {
      const email = String(params[0]).toLowerCase();
      return [targetState.users.filter((u) => u.email.toLowerCase() === email).slice(0, 1)];
    }
    if (sql.startsWith('INSERT INTO users (')) {
      const id = targetState.nextIds.users++;
      targetState.users.push({
        id,
        full_name: params[0],
        email: params[1],
        password_hash: params[2],
        department_id: params[3],
        license_no: params[4],
        signature_image: null,
        stamp_image: null,
        is_active: 1,
        created_at: new Date().toISOString(),
      });
      return [{ insertId: id }];
    }
    if (sql.startsWith('UPDATE users SET full_name = ?, email = ?, department_id = ?, license_no = ? WHERE id = ?')) {
      const u = targetState.users.find((x) => x.id === Number(params[4]));
      if (u) {
        u.full_name = params[0];
        u.email = params[1];
        u.department_id = params[2];
        u.license_no = params[3];
      }
      return [{ affectedRows: u ? 1 : 0 }];
    }
    if (sql.includes('FROM revoked_tokens WHERE jti = ?')) {
      const jti = String(params[0]);
      const now = Date.now();
      const found = targetState.revoked_tokens.some(
        (rt) => rt.jti === jti && rt.expires_at_ms > now
      );
      return [found ? [{ revoked: 1 }] : []];
    }

    if (sql.startsWith('INSERT INTO revoked_tokens')) {
      const jti = String(params[0]);
      const userId = Number(params[1]);
      const expMs = Number(params[2]) * 1000;
      const existing = targetState.revoked_tokens.find((rt) => rt.jti === jti);
      if (existing) {
        existing.expires_at_ms = expMs;
      } else {
        targetState.revoked_tokens.push({ jti, user_id: userId, expires_at_ms: expMs });
      }
      return [{ affectedRows: 1 }];
    }

    if (sql.startsWith('UPDATE users SET token_version = token_version + 1 WHERE id = ?')) {
      const u = targetState.users.find((x) => x.id === Number(params[0]));
      if (u) {
        u.token_version = (Number(u.token_version) || 1) + 1;
      }
      return [{ affectedRows: u ? 1 : 0 }];
    }

    if (sql.startsWith('UPDATE users SET is_active = ? WHERE id = ?')) {
      const u = targetState.users.find((x) => x.id === Number(params[1]));
      if (u) u.is_active = Number(params[0]);
      return [{ affectedRows: u ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE users SET password_hash = ? WHERE id = ?')) {
      const u = targetState.users.find((x) => x.id === Number(params[1]));
      if (u) u.password_hash = params[0];
      return [{ affectedRows: u ? 1 : 0 }];
    }
    if (sql.includes('FROM sod_conflict_rules')) {
      return [
        (targetState.sod_conflict_rules || []).filter(
          (r) => Number(r.is_active) === 1 && r.rule_type === 'static_role_pair'
        ),
      ];
    }
    if (sql.startsWith('UPDATE user_roles SET is_active = 0')) {
      const [revToken, revokedBy, aid, uid] = params;
      const row = targetState.user_roles.find((ur) => Number(ur.id) === Number(aid) && ur.user_id === Number(uid));
      if (row) {
        row.is_active = 0;
        row.active_revoked_token = Number(revToken);
        row.revoked_by = Number(revokedBy);
        row.revoked_at = new Date().toISOString();
      }
      return [{ affectedRows: row ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE user_roles SET is_active = 1')) {
      const [aid, uid] = params;
      const row = targetState.user_roles.find((ur) => Number(ur.id) === Number(aid) && ur.user_id === Number(uid));
      if (row) {
        row.is_active = 1;
        row.active_revoked_token = 0;
        row.revoked_by = null;
        row.revoked_at = null;
      }
      return [{ affectedRows: row ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE user_roles SET active_revoked_token = ?')) {
      const [revToken, revokedBy, aid] = params;
      const row = targetState.user_roles.find((ur) => Number(ur.id) === Number(aid));
      if (row) {
        row.active_revoked_token = Number(revToken);
        row.revoked_by = Number(revokedBy);
        row.revoked_at = new Date().toISOString();
      }
      return [{ affectedRows: row ? 1 : 0 }];
    }
    if (sql.startsWith('DELETE FROM user_roles WHERE id = ? AND user_id = ?')) {
      const before = targetState.user_roles.length;
      targetState.user_roles = targetState.user_roles.filter(
        (ur) => !(Number(ur.id) === Number(params[0]) && ur.user_id === Number(params[1]))
      );
      return [{ affectedRows: before - targetState.user_roles.length }];
    }
    if (sql.startsWith('DELETE FROM user_roles WHERE user_id = ? AND role_id = ?')) {
      targetState.user_roles = targetState.user_roles.filter(
        (ur) => !(ur.user_id === Number(params[0]) && ur.role_id === Number(params[1]))
      );
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('DELETE FROM user_roles WHERE user_id = ?')) {
      targetState.user_roles = targetState.user_roles.filter((ur) => ur.user_id !== Number(params[0]));
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('INSERT INTO user_roles (user_id, role_id, facility_id')) {
      const id = targetState.nextIds.user_roles++;
      targetState.user_roles.push({
        id,
        user_id: Number(params[0]),
        role_id: Number(params[1]),
        facility_id: params[2] ?? null,
        department_id: params[3] ?? null,
        scope_type: params[4] || 'unassigned',
        is_active: params[5] !== undefined ? Number(params[5]) : 1,
        starts_at: params[6] || null,
        expires_at: params[7] || null,
        granted_by: params[8] ?? null,
        created_at: new Date().toISOString(),
      });
      return [{ insertId: id, affectedRows: 1 }];
    }
    if (sql.startsWith('INSERT INTO user_roles (user_id, role_id)')) {
      const id = targetState.nextIds.user_roles++;
      targetState.user_roles.push({
        id,
        user_id: Number(params[0]),
        role_id: Number(params[1]),
        scope_type: 'unassigned',
        facility_id: null,
        department_id: null,
        is_active: 1,
        starts_at: null,
        expires_at: null,
      });
      return [{ insertId: id, affectedRows: 1 }];
    }

    // 9. Roles & Role Permissions
    if (sql.includes('FROM roles WHERE id IN (')) {
      const ids = new Set(params.map(Number));
      return [targetState.roles.filter((r) => ids.has(r.id)).sort((a, b) => a.id - b.id)];
    }
    if (sql.includes('FROM roles WHERE id = ?')) {
      const rid = Number(params[0]);
      return [targetState.roles.filter((r) => r.id === rid)];
    }
    if (sql.startsWith('SELECT id FROM roles WHERE LOWER(name) = ? AND id <> ?')) {
      const name = String(params[0]).toLowerCase();
      const rid = Number(params[1]);
      return [targetState.roles.filter((r) => r.name.toLowerCase() === name && r.id !== rid)];
    }
    if (sql.startsWith('SELECT id FROM roles WHERE LOWER(name) = ?')) {
      const name = String(params[0]).toLowerCase();
      return [targetState.roles.filter((r) => r.name.toLowerCase() === name)];
    }
    if (sql.includes('FROM facilities WHERE id = ?')) {
      const fid = Number(params[0]);
      return [targetState.facilities.filter((f) => f.id === fid).slice(0, 1)];
    }
    if (sql.includes('SELECT id, code, name, facility_type, is_active FROM facilities')) {
      const activeOnly = sql.includes('WHERE is_active = 1');
      return [
        targetState.facilities
          .filter((f) => !activeOnly || Number(f.is_active) === 1)
          .sort((a, b) => a.id - b.id),
      ];
    }
    if (sql.includes('SELECT id FROM facilities WHERE is_active = 1')) {
      return [
        targetState.facilities
          .filter((f) => Number(f.is_active) === 1)
          .sort((a, b) => a.id - b.id)
          .slice(0, 2)
          .map((f) => ({ id: f.id })),
      ];
    }
    if (sql.startsWith('INSERT INTO roles (name, display_name, description, role_category, is_system, facility_id)')) {
      const id = targetState.nextIds.roles++;
      targetState.roles.push({
        id,
        name: params[0],
        display_name: params[1] ?? null,
        description: params[2] ?? null,
        role_category: params[3] ?? 'admin_ops',
        is_system: 0,
        facility_id: params[4] ?? null,
      });
      return [{ insertId: id }];
    }
    if (sql.startsWith('INSERT INTO roles (name, display_name, role_category, is_system, facility_id)')) {
      const id = targetState.nextIds.roles++;
      targetState.roles.push({
        id,
        name: params[0],
        display_name: params[1] ?? null,
        description: null,
        role_category: params[2] ?? 'admin_ops',
        is_system: 0,
        facility_id: params[3] ?? null,
      });
      return [{ insertId: id }];
    }
    if (sql.startsWith('INSERT INTO roles (name)')) {
      const id = targetState.nextIds.roles++;
      targetState.roles.push({
        id,
        name: params[0],
        display_name: null,
        description: null,
        role_category: 'admin_ops',
        is_system: 0,
        facility_id: null,
      });
      return [{ insertId: id }];
    }
    if (sql.startsWith('UPDATE roles SET name = ?, display_name = ?, description = ?, role_category = ? WHERE id = ?')) {
      const r = targetState.roles.find((x) => x.id === Number(params[4]));
      if (r) {
        r.name = params[0];
        r.display_name = params[1] ?? null;
        r.description = params[2] ?? null;
        r.role_category = params[3] ?? null;
      }
      return [{ affectedRows: r ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE roles SET name = ?, display_name = ?, role_category = ? WHERE id = ?')) {
      const r = targetState.roles.find((x) => x.id === Number(params[3]));
      if (r) {
        r.name = params[0];
        r.display_name = params[1] ?? null;
        r.role_category = params[2] ?? null;
      }
      return [{ affectedRows: r ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE roles SET name = ? WHERE id = ?')) {
      const r = targetState.roles.find((x) => x.id === Number(params[1]));
      if (r) r.name = params[0];
      return [{ affectedRows: r ? 1 : 0 }];
    }
    if (sql.startsWith('SELECT user_id FROM user_roles WHERE role_id = ? FOR UPDATE')) {
      return [targetState.user_roles.filter((ur) => ur.role_id === Number(params[0]))];
    }
    if (sql.includes('SELECT COUNT(DISTINCT user_id) AS user_count') || sql.startsWith('SELECT COUNT(*) AS user_count FROM user_roles WHERE role_id = ?')) {
      const rid = Number(params[0]);
      const nowMs = Date.now();
      const uids = new Set(
        targetState.user_roles
          .filter((ur) => {
            if (ur.role_id !== rid) return false;
            if (ur.is_active !== undefined && Number(ur.is_active) !== 1) return false;
            if (ur.starts_at && new Date(ur.starts_at).getTime() > nowMs) return false;
            if (ur.expires_at && new Date(ur.expires_at).getTime() <= nowMs) return false;
            return true;
          })
          .map((ur) => ur.user_id)
      );
      return [[{ user_count: uids.size }]];
    }
    if (sql.startsWith('DELETE FROM role_permissions WHERE role_id = ? AND permission_id IN')) {
      const rid = Number(params[0]);
      const rmIds = new Set(params.slice(1).map(Number));
      targetState.role_permissions = targetState.role_permissions.filter(
        (rp) => !(rp.role_id === rid && rmIds.has(rp.permission_id))
      );
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('DELETE FROM role_permissions WHERE role_id = ? AND permission_id = ?')) {
      targetState.role_permissions = targetState.role_permissions.filter(
        (rp) => !(rp.role_id === Number(params[0]) && rp.permission_id === Number(params[1]))
      );
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('DELETE FROM role_permissions WHERE role_id = ?')) {
      targetState.role_permissions = targetState.role_permissions.filter((rp) => rp.role_id !== Number(params[0]));
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('DELETE FROM roles WHERE id = ?')) {
      targetState.roles = targetState.roles.filter((r) => r.id !== Number(params[0]));
      return [{ affectedRows: 1 }];
    }
    if (sql.includes('FROM roles r') && sql.includes('LEFT JOIN')) {
      const nowMs = Date.now();
      return [
        targetState.roles.map((r) => ({
          id: r.id,
          name: r.name,
          display_name: r.display_name || null,
          description: r.description || null,
          role_category: r.role_category || null,
          is_system: r.is_system ?? 0,
          facility_id: r.facility_id ?? null,
          user_count: new Set(
            targetState.user_roles
              .filter((ur) => {
                if (ur.role_id !== r.id) return false;
                if (ur.is_active !== undefined && Number(ur.is_active) !== 1) return false;
                if (ur.starts_at && new Date(ur.starts_at).getTime() > nowMs) return false;
                if (ur.expires_at && new Date(ur.expires_at).getTime() <= nowMs) return false;
                return true;
              })
              .map((ur) => ur.user_id)
          ).size,
          permission_count: targetState.role_permissions.filter((rp) => rp.role_id === r.id).length,
        })),
      ];
    }
    if (sql.includes('FROM user_roles ur') && sql.includes('INNER JOIN users u ON u.id = ur.user_id') && sql.includes('WHERE ur.role_id = ?')) {
      const rid = Number(params[0]);
      const seenUids = new Set();
      return [
        targetState.user_roles
          .filter((ur) => ur.role_id === rid)
          .map((ur, idx) => {
            const u = targetState.users.find((x) => x.id === ur.user_id);
            if (!u) return null;
            const dept = targetState.departments.find((d) => d.id === u.department_id);
            const ad = targetState.departments.find((d) => d.id === ur.department_id);
            const af = targetState.facilities.find((f) => f.id === ur.facility_id);
            return {
              assignment_id: ur.id ?? idx + 1,
              ...u,
              department_name: dept ? dept.name : null,
              assignment_facility_id: ur.facility_id ?? null,
              assignment_facility_name: af ? af.name : null,
              assignment_department_id: ur.department_id ?? null,
              assignment_department_name: ad ? ad.name : null,
              scope_type: ur.scope_type || 'unassigned',
              assignment_is_active: ur.is_active !== undefined ? ur.is_active : 1,
              starts_at: ur.starts_at || null,
              expires_at: ur.expires_at || null,
            };
          })
          .filter((row) => {
            if (!row) return false;
            if (seenUids.has(row.id) && row.scope_type === 'unassigned') return false;
            seenUids.add(row.id);
            return true;
          }),
      ];
    }
    if (sql.includes('FROM role_permissions rp INNER JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = ?')) {
      const rid = Number(params[0]);
      const pids = new Set(targetState.role_permissions.filter((rp) => rp.role_id === rid).map((rp) => rp.permission_id));
      return [targetState.permissions.filter((p) => pids.has(p.id))];
    }
    if (sql.includes('FROM role_permissions rp INNER JOIN roles r ON r.id = rp.role_id')) {
      return [
        targetState.role_permissions.map((rp) => {
          const r = targetState.roles.find((x) => x.id === rp.role_id);
          return { permission_id: rp.permission_id, role_id: rp.role_id, role_name: r ? r.name : '' };
        }),
      ];
    }
    if (sql.startsWith('SELECT role_id, permission_id FROM role_permissions WHERE role_id = ? AND permission_id = ?')) {
      return [
        targetState.role_permissions.filter(
          (rp) => rp.role_id === Number(params[0]) && rp.permission_id === Number(params[1])
        ),
      ];
    }
    if (sql.startsWith('INSERT INTO role_permissions (role_id, permission_id)')) {
      targetState.role_permissions.push({ role_id: Number(params[0]), permission_id: Number(params[1]) });
      return [{ affectedRows: 1 }];
    }

    // 10. Permissions queries
    if (sql.includes('FROM permissions WHERE id IN (')) {
      const ids = new Set(params.map(Number));
      return [targetState.permissions.filter((p) => ids.has(p.id))];
    }
    if (sql.includes('FROM permissions WHERE id = ?')) {
      return [targetState.permissions.filter((p) => p.id === Number(params[0]))];
    }
    if (sql.includes('FROM permissions p')) {
      let list = [...targetState.permissions];
      let idx = 0;
      if (sql.includes('LOWER(p.module_name) = LOWER(?)')) {
        const mod = String(params[idx++]).toLowerCase();
        list = list.filter((p) => p.module_name.toLowerCase() === mod);
      }
      if (sql.includes('p.permission_code LIKE ?')) {
        const pat = params[idx];
        list = list.filter(
          (p) => likeMatches(p.permission_code, pat) || likeMatches(p.permission_name, pat) || likeMatches(p.module_name, pat)
        );
      }
      return [list];
    }

    // 11. Departments queries
    if (
      sql.includes('SELECT id, name, is_active FROM departments WHERE id = ?') ||
      sql.includes('SELECT id, is_active FROM departments WHERE id = ?') ||
      sql.includes('SELECT id FROM departments WHERE id = ?')
    ) {
      return [targetState.departments.filter((d) => d.id === Number(params[0]))];
    }
    if (sql.includes('SELECT d.id, d.name, d.type, d.is_active') && !sql.includes('staff_count')) {
      let list = [...targetState.departments];
      let idx = 0;
      if (sql.includes('WHERE d.id = ?')) {
        list = list.filter((d) => d.id === Number(params[0]));
      } else {
        if (sql.includes('d.name LIKE ?')) {
          const pat = params[idx++];
          list = list.filter((d) => likeMatches(d.name, pat));
        }
        if (sql.includes('d.type = ?')) {
          const tp = params[idx++];
          list = list.filter((d) => d.type === tp);
        }
        if (sql.includes('d.is_active = ?')) {
          const act = Number(params[idx++]);
          list = list.filter((d) => Number(d.is_active) === act);
        }
      }
      return [list];
    }
    if (sql.includes('FROM departments d LEFT JOIN')) {
      let list = [...targetState.departments];
      if (sql.includes('d.name LIKE ?')) {
        list = list.filter((d) => likeMatches(d.name, params[0]));
      }
      return [
        list.map((d) => ({
          ...d,
          staff_count: targetState.users.filter((u) => u.department_id === d.id).length,
          active_staff_count: targetState.users.filter((u) => u.department_id === d.id && u.is_active === 1).length,
          ward_count: targetState.wards.filter((w) => w.department_id === d.id && w.is_active === 1).length,
          appointment_count: targetState.appointments.filter((a) => a.department_id === d.id).length,
        })),
      ];
    }
    if (sql.includes('FROM users u LEFT JOIN user_roles') && sql.includes('WHERE u.department_id = ?')) {
      const did = Number(params[0]);
      return [
        targetState.users
          .filter((u) => u.department_id === did)
          .map((u) => ({
            ...u,
            role_names: targetState.user_roles
              .filter((ur) => ur.user_id === u.id)
              .map((ur) => targetState.roles.find((r) => r.id === ur.role_id)?.name)
              .filter(Boolean)
              .join(','),
          })),
      ];
    }
    if (sql.includes('SELECT COUNT(*) AS ward_count FROM wards')) {
      return [[{ ward_count: targetState.wards.filter((w) => w.department_id === Number(params[0]) && w.is_active === 1).length }]];
    }
    if (sql.includes('SELECT COUNT(*) AS appointment_count FROM appointments')) {
      return [[{ appointment_count: targetState.appointments.filter((a) => a.department_id === Number(params[0])).length }]];
    }
    if (sql.startsWith('SELECT id FROM departments WHERE LOWER(name) = LOWER(?) AND id <> ?')) {
      return [
        targetState.departments.filter(
          (d) => d.name.toLowerCase() === String(params[0]).toLowerCase() && d.id !== Number(params[1])
        ),
      ];
    }
    if (sql.startsWith('SELECT id FROM departments WHERE LOWER(name) = LOWER(?) LIMIT 1')) {
      return [targetState.departments.filter((d) => d.name.toLowerCase() === String(params[0]).toLowerCase())];
    }
    if (sql.startsWith('SELECT id, name, type, is_active FROM departments WHERE id = ? FOR UPDATE')) {
      return [targetState.departments.filter((d) => d.id === Number(params[0]))];
    }
    if (sql.startsWith('INSERT INTO departments')) {
      const id = targetState.nextIds.departments++;
      targetState.departments.push({ id, name: params[0], type: params[1], is_active: 1 });
      return [{ insertId: id }];
    }
    if (sql.startsWith('UPDATE departments SET name = ?, type = ? WHERE id = ?')) {
      const d = targetState.departments.find((x) => x.id === Number(params[2]));
      if (d) {
        d.name = params[0];
        d.type = params[1];
      }
      return [{ affectedRows: d ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE departments SET is_active = ? WHERE id = ?')) {
      const d = targetState.departments.find((x) => x.id === Number(params[1]));
      if (d) d.is_active = Number(params[0]);
      return [{ affectedRows: d ? 1 : 0 }];
    }

    // 12. Audit logs
    if (sql.startsWith('INSERT INTO audit_logs')) {
      const id = targetState.nextIds.audit_logs++;
      targetState.audit_logs.push({
        id,
        user_id: params[0],
        action: params[1],
        table_name: params[2],
        record_id: params[3],
        old_value: params[4],
        new_value: params[5],
        reason: params[6],
        created_at: new Date().toISOString(),
      });
      return [{ insertId: id }];
    }
    if (sql.startsWith('SELECT COUNT(*) AS audit_count FROM audit_logs WHERE user_id = ?')) {
      return [[{ audit_count: targetState.audit_logs.filter((a) => a.user_id === Number(params[0])).length }]];
    }
    if (sql.startsWith('SELECT COUNT(*) AS total FROM audit_logs a')) {
      let list = [...targetState.audit_logs];
      let idx = 0;
      if (sql.includes('a.user_id = ?')) {
        const uid = Number(params[idx++]);
        list = list.filter((a) => a.user_id === uid);
      }
      if (sql.includes('a.action = ?')) {
        const act = params[idx++];
        list = list.filter((a) => a.action === act);
      }
      if (sql.includes('a.table_name = ?')) {
        const tbl = params[idx++];
        list = list.filter((a) => a.table_name === tbl);
      }
      if (sql.includes('a.record_id = ?')) {
        const rid = Number(params[idx++]);
        list = list.filter((a) => a.record_id === rid);
      }
      if (sql.includes('a.reason LIKE ?')) {
        const pat = params[idx];
        list = list.filter((a) => {
          const u = targetState.users.find((x) => x.id === a.user_id);
          return (
            likeMatches(a.reason, pat) ||
            likeMatches(a.table_name, pat) ||
            likeMatches(u ? u.full_name : null, pat) ||
            likeMatches(u ? u.email : null, pat)
          );
        });
      }
      return [[{ total: list.length }]];
    }
    if (sql.includes('FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id') && sql.includes('WHERE a.id = ?')) {
      const row = targetState.audit_logs.find((a) => a.id === Number(params[0]));
      if (!row) return [[]];
      const u = targetState.users.find((x) => x.id === row.user_id);
      return [[{ ...row, actor_full_name: u ? u.full_name : null, actor_email: u ? u.email : null }]];
    }
    if (sql.includes('FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id')) {
      let list = [...targetState.audit_logs];
      let idx = 0;
      if (sql.includes('a.user_id = ?')) {
        const uid = Number(params[idx++]);
        list = list.filter((a) => a.user_id === uid);
      }
      if (sql.includes('a.action = ?')) {
        const act = params[idx++];
        list = list.filter((a) => a.action === act);
      }
      if (sql.includes('a.table_name = ?')) {
        const tbl = params[idx++];
        list = list.filter((a) => a.table_name === tbl);
      }
      if (sql.includes('a.record_id = ?')) {
        const rid = Number(params[idx++]);
        list = list.filter((a) => a.record_id === rid);
      }
      if (sql.includes('a.reason LIKE ?')) {
        const pat = params[idx];
        list = list.filter((a) => {
          const u = targetState.users.find((x) => x.id === a.user_id);
          return (
            likeMatches(a.reason, pat) ||
            likeMatches(a.table_name, pat) ||
            likeMatches(u ? u.full_name : null, pat) ||
            likeMatches(u ? u.email : null, pat)
          );
        });
      }
      const rows = list
        .slice()
        .reverse()
        .map((a) => {
          const u = targetState.users.find((x) => x.id === a.user_id);
          return { ...a, actor_full_name: u ? u.full_name : null, actor_email: u ? u.email : null };
        });
      return [rows];
    }

    if (
      sql.includes('FROM audit_logs al') &&
      sql.includes('LEFT JOIN users u ON u.id = al.user_id') &&
      (sql.includes("al.table_name = 'prescriptions'") ||
        sql.includes("al.table_name = 'service_orders'") ||
        sql.includes("al.table_name = 'invoices'"))
    ) {
      const targetId = Number(params[0]);
      let filtered = [];
      if (sql.includes("al.table_name = 'prescriptions'")) {
        const dispIds = new Set(params.slice(1).map(Number));
        filtered = targetState.audit_logs.filter(
          (a) =>
            (a.table_name === 'prescriptions' && Number(a.record_id) === targetId) ||
            (a.table_name === 'prescription_dispensations' && dispIds.has(Number(a.record_id)))
        );
      } else if (sql.includes("al.table_name = 'invoices'")) {
        const payIds = new Set(targetState.payments.filter((p) => Number(p.invoice_id) === targetId).map((p) => Number(p.id)));
        const clIds = new Set(targetState.insurance_claims.filter((c) => Number(c.invoice_id) === targetId).map((c) => Number(c.id)));
        filtered = targetState.audit_logs.filter(
          (a) =>
            (a.table_name === 'invoices' && Number(a.record_id) === targetId) ||
            (a.table_name === 'payments' && payIds.has(Number(a.record_id))) ||
            (a.table_name === 'insurance_claims' && clIds.has(Number(a.record_id)))
        );
      } else if (sql.includes("al.table_name = 'service_orders'")) {
        const specIds = new Set(
          targetState.lab_specimens.filter((s) => Number(s.service_order_id) === targetId).map((s) => Number(s.id))
        );
        const rep = targetState.diagnostic_reports.find((r) => Number(r.service_order_id) === targetId);
        filtered = targetState.audit_logs.filter(
          (a) =>
            (a.table_name === 'service_orders' && Number(a.record_id) === targetId) ||
            (a.table_name === 'lab_specimens' && specIds.has(Number(a.record_id))) ||
            (rep && a.table_name === 'diagnostic_reports' && Number(a.record_id) === Number(rep.id))
        );
      }
      return [
        filtered
          .slice()
          .reverse()
          .slice(0, 50)
          .map((a) => {
            const u = targetState.users.find((x) => x.id === a.user_id);
            return {
              id: a.id,
              user_id: a.user_id,
              actor_name: u ? u.full_name : null,
              action: a.action,
              table_name: a.table_name,
              record_id: a.record_id,
              reason: a.reason || null,
              created_at: a.created_at || new Date().toISOString(),
            };
          }),
      ];
    }
    if (sql.includes('SELECT COUNT(*) AS total_patients FROM patients')) {
      return [[{ total_patients: targetState.patients.length }]];
    }
    if (sql.includes('AS total_staff') && sql.includes('FROM users')) {
      return [[{ total_staff: targetState.users.length, active_staff: targetState.users.filter((u) => u.is_active === 1).length }]];
    }
    if (sql.includes('AS total_departments') && sql.includes('FROM departments')) {
      return [[{ total_departments: targetState.departments.length, active_departments: targetState.departments.filter((d) => d.is_active === 1).length }]];
    }
    if (sql.includes('AS total_visits') && sql.includes('FROM visits')) {
      return [[{ total_visits: targetState.visits.length, pending_visits: 0, in_progress_visits: 0, completed_visits: targetState.visits.length }]];
    }
    if (sql.includes('AS total_admissions') && sql.includes('FROM admissions')) {
      return [[{ total_admissions: targetState.admissions.length, active_admissions: targetState.admissions.filter((a) => a.status === 'admitted').length }]];
    }
    if (sql.includes('AS invoice_count') && sql.includes('FROM invoices i')) {
      const total = targetState.invoices.reduce((s, i) => s + i.total_amount, 0);
      const pat = targetState.invoices.reduce((s, i) => s + i.patient_amount, 0);
      const ins = targetState.invoices.reduce((s, i) => s + i.insurance_amount, 0);
      return [[{ invoice_count: targetState.invoices.length, total_invoiced: total, patient_billed: pat, insurance_billed: ins }]];
    }
    if (sql.includes('GROUP BY i.status')) {
      return [[{ status: 'partial', count: targetState.invoices.length, total_amount: 10000 }]];
    }
    if (sql.includes('AS payment_count') && sql.includes('FROM payments p')) {
      const tot = targetState.payments.reduce((s, p) => s + p.amount, 0);
      const pat = targetState.payments.filter((p) => p.method !== 'insurance').reduce((s, p) => s + p.amount, 0);
      const ins = targetState.payments.filter((p) => p.method === 'insurance').reduce((s, p) => s + p.amount, 0);
      return [[{ payment_count: targetState.payments.length, total_collected: tot, patient_collected: pat, insurance_collected: ins }]];
    }
    if (sql.includes('GROUP BY p.method')) {
      const recorded = targetState.payments.filter((p) => p.status !== 'reversed');
      const byM = {};
      for (const p of recorded) {
        byM[p.method] = byM[p.method] || { method: p.method, payment_count: 0, total_amount: 0 };
        byM[p.method].payment_count += 1;
        byM[p.method].total_amount += Number(p.amount || 0);
      }
      return [Object.values(byM)];
    }
    if (sql.includes('AS patient_outstanding') && sql.includes('FROM invoices i')) {
      return [[{ unpaid_invoice_count: 1, patient_outstanding: 0, insurance_outstanding: 8000, total_outstanding: 8000 }]];
    }
    if (sql.includes('GROUP BY DATE(i.created_at)')) {
      return [[{ date: '2026-12-06', invoice_count: 1, total_invoiced: 10000 }]];
    }
    if (sql.includes('GROUP BY DATE(p.paid_at)')) {
      return [[{ date: '2026-12-06', payment_count: 1, total_collected: 2000, patient_collected: 2000, insurance_collected: 0 }]];
    }
    if (sql.includes('AS today_count') && sql.includes('FROM appointments a')) {
      return [[{ total: 2, today_count: 2, scheduled: 1, confirmed: 0, checked_in: 0, completed: 1, cancelled: 0, no_show: 0 }]];
    }
    if (sql.includes('GROUP BY a.department_id')) {
      return [[{ department_id: 2, department_name: 'OPD_50%', total: 2, pending: 1, completed: 1, cancelled: 0, no_show: 0 }]];
    }
    if (sql.includes('GROUP BY a.doctor_id')) {
      return [[{ doctor_id: 4, doctor_name: 'Doctor User', total: 2, completed: 1, pending: 1, cancelled: 0, no_show: 0 }]];
    }
    if (sql.includes('GROUP BY a.appointment_date')) {
      return [[{ date: '2026-12-06', total: 2, completed: 1, pending: 1, cancelled: 0, no_show: 0 }]];
    }
    if (sql.includes('FROM wards w') && !sql.includes('w.*, d.name AS department_name')) {
      return [[{
        ward_id: 1,
        ward_name: 'General Ward',
        ward_type: 'general',
        department_id: 2,
        department_name: 'OPD_50%',
        total_beds: 2,
        available_beds: 1,
        occupied_beds: 1,
        reserved_beds: 0,
        maintenance_beds: 0,
        active_admissions: 1,
      }]];
    }

    // 14. Patients, Emergency Contacts & History queries
    if (
      sql.includes("REPLACE(UPPER(COALESCE(p.national_id, '')), ' ', '') = ?") ||
      sql.includes('LOWER(TRIM(p.full_name)) = ?') ||
      sql.includes("REPLACE(COALESCE(p.phone, ''), ' ', '') = ?")
    ) {
      let list = [...targetState.patients];
      let idx = 0;
      const hasNid = sql.includes("REPLACE(UPPER(COALESCE(p.national_id, '')), ' ', '') = ?");
      const hasNameDob = sql.includes('LOWER(TRIM(p.full_name)) = ?');
      const hasPhoneDob = sql.includes("REPLACE(COALESCE(p.phone, ''), ' ', '') = ?");
      const nidVal = hasNid ? String(params[idx++]) : null;
      const nameVal = hasNameDob ? String(params[idx++]) : null;
      const dobNameVal = hasNameDob ? String(params[idx++]) : null;
      const phoneVal = hasPhoneDob ? String(params[idx++]) : null;
      const dobPhoneVal = hasPhoneDob ? String(params[idx++]) : null;
      const excludeId = sql.includes('p.id <> ?') ? Number(params[idx++]) : null;

      list = list.filter((p) => {
        if (excludeId && p.id === excludeId) return false;
        const pNid = (p.national_id || '').replace(/\s+/g, '').trim().toUpperCase();
        const pName = (p.full_name || '').trim().toLowerCase();
        const pPhone = (p.phone || '').replace(/\s+/g, '').trim();
        const pDob = String(p.date_of_birth || '').slice(0, 10);
        return (
          (hasNid && pNid && pNid === nidVal) ||
          (hasNameDob && pName === nameVal && pDob === dobNameVal) ||
          (hasPhoneDob && pPhone && pPhone === phoneVal && pDob === dobPhoneVal)
        );
      });
      return [list.slice(0, 10)];
    }

    if (sql.includes('SELECT COUNT(*) AS total FROM patients p')) {
      let list = [...targetState.patients];
      let idx = 0;
      if (sql.includes('p.patient_no LIKE ?')) {
        const pat = params[idx];
        idx += 4;
        list = list.filter(
          (p) =>
            likeMatches(p.patient_no, pat) ||
            likeMatches(p.full_name, pat) ||
            likeMatches(p.national_id || '', pat) ||
            likeMatches(p.phone || '', pat)
        );
      }
      if (sql.includes('p.sex = ?')) {
        const sx = params[idx++];
        list = list.filter((p) => p.sex === sx);
      }
      if (sql.includes('p.blood_group = ?')) {
        const bg = params[idx++];
        list = list.filter((p) => p.blood_group === bg);
      }
      if (sql.includes('p.nationality_group = ?')) {
        const ng = params[idx++];
        list = list.filter((p) => p.nationality_group === ng);
      }
      if (sql.includes('p.in_catchment_area = ?')) {
        const ica = Number(params[idx++]);
        list = list.filter((p) => Number(p.in_catchment_area) === ica);
      }
      return [[{ total: list.length }]];
    }

    if (sql.includes('FROM patients p') && sql.includes('LIMIT ? OFFSET ?')) {
      let list = [...targetState.patients];
      let idx = 0;
      if (sql.includes('p.patient_no LIKE ?')) {
        const pat = params[idx];
        idx += 4;
        list = list.filter(
          (p) =>
            likeMatches(p.patient_no, pat) ||
            likeMatches(p.full_name, pat) ||
            likeMatches(p.national_id || '', pat) ||
            likeMatches(p.phone || '', pat)
        );
      }
      if (sql.includes('p.sex = ?')) {
        const sx = params[idx++];
        list = list.filter((p) => p.sex === sx);
      }
      if (sql.includes('p.blood_group = ?')) {
        const bg = params[idx++];
        list = list.filter((p) => p.blood_group === bg);
      }
      if (sql.includes('p.nationality_group = ?')) {
        const ng = params[idx++];
        list = list.filter((p) => p.nationality_group === ng);
      }
      if (sql.includes('p.in_catchment_area = ?')) {
        const ica = Number(params[idx++]);
        list = list.filter((p) => Number(p.in_catchment_area) === ica);
      }
      const limit = Number(params[idx++]);
      const offset = Number(params[idx++]);
      const mapped = list
        .slice()
        .sort((a, b) => b.id - a.id)
        .slice(offset, offset + limit)
        .map((p) => {
          const creator = targetState.users.find((u) => u.id === p.created_by);
          return {
            ...p,
            created_by_name: creator ? creator.full_name : null,
            emergency_contact_count: targetState.patient_emergency_contacts.filter((c) => c.patient_id === p.id).length,
            visit_count: targetState.visits.filter((v) => v.patient_id === p.id).length,
          };
        });
      return [mapped];
    }

    if (sql.includes('FROM patients p') && sql.includes('WHERE p.id = ?')) {
      const pid = Number(params[0]);
      const p = targetState.patients.find((x) => x.id === pid);
      if (!p) return [[]];
      const creator = targetState.users.find((u) => u.id === p.created_by);
      return [[{ ...p, created_by_name: creator ? creator.full_name : null }]];
    }

    if (sql.includes('FROM patients WHERE id = ?')) {
      const pid = Number(params[0]);
      return [targetState.patients.filter((x) => x.id === pid).slice(0, 1)];
    }

    if (sql.includes('AS visit_count') && sql.includes('AS appointment_count')) {
      const pid = Number(params[0]);
      return [[{
        visit_count: targetState.visits.filter((v) => v.patient_id === pid).length,
        appointment_count: targetState.appointments.filter((a) => a.patient_id === pid).length,
        admission_count: targetState.admissions.filter((adm) => adm.patient_id === pid).length,
        active_insurance_count: targetState.patient_insurances.filter((pi) => pi.patient_id === pid && Number(pi.is_active) === 1).length,
        document_count: targetState.patient_documents.filter((pd) => pd.patient_id === pid).length,
      }]];
    }

    if (sql.startsWith('INSERT INTO patients (')) {
      const id = targetState.nextIds.patients++;
      targetState.patients.push({
        id,
        patient_no: params[0],
        full_name: params[1],
        sex: params[2],
        date_of_birth: params[3],
        national_id: params[4],
        phone: params[5],
        district: params[6],
        sector: params[7],
        cell: params[8],
        village: params[9],
        nationality_group: params[10],
        in_catchment_area: params[11],
        blood_group: params[12],
        allergies: params[13],
        chronic_diseases: params[14],
        qr_token: params[15],
        created_by: params[16],
        registered_facility_id: params[17],
        created_at: new Date().toISOString(),
      });
      return [{ insertId: id }];
    }

    if (sql.startsWith('UPDATE patients SET full_name = ?')) {
      const pid = Number(params[14]);
      const p = targetState.patients.find((x) => x.id === pid);
      if (p) {
        p.full_name = params[0];
        p.sex = params[1];
        p.date_of_birth = params[2];
        p.national_id = params[3];
        p.phone = params[4];
        p.district = params[5];
        p.sector = params[6];
        p.cell = params[7];
        p.village = params[8];
        p.nationality_group = params[9];
        p.in_catchment_area = params[10];
        p.blood_group = params[11];
        p.allergies = params[12];
        p.chronic_diseases = params[13];
      }
      return [{ affectedRows: p ? 1 : 0 }];
    }

    if (sql.includes('FROM patient_emergency_contacts WHERE id = ? AND patient_id = ?')) {
      const cid = Number(params[0]);
      const pid = Number(params[1]);
      return [targetState.patient_emergency_contacts.filter((c) => c.id === cid && c.patient_id === pid)];
    }

    if (sql.includes('FROM patient_emergency_contacts WHERE patient_id = ?')) {
      const pid = Number(params[0]);
      return [
        targetState.patient_emergency_contacts
          .filter((c) => c.patient_id === pid)
          .slice()
          .sort((a, b) => Number(b.is_primary) - Number(a.is_primary) || a.id - b.id),
      ];
    }

    if (sql.startsWith('UPDATE patient_emergency_contacts SET is_primary = 0 WHERE patient_id = ? AND id <> ?')) {
      const pid = Number(params[0]);
      const cid = Number(params[1]);
      for (const c of targetState.patient_emergency_contacts) {
        if (c.patient_id === pid && c.id !== cid) c.is_primary = 0;
      }
      return [{ affectedRows: 1 }];
    }

    if (sql.startsWith('UPDATE patient_emergency_contacts SET is_primary = 0 WHERE patient_id = ?')) {
      const pid = Number(params[0]);
      for (const c of targetState.patient_emergency_contacts) {
        if (c.patient_id === pid) c.is_primary = 0;
      }
      return [{ affectedRows: 1 }];
    }

    if (sql.startsWith('UPDATE patient_emergency_contacts SET is_primary = 1 WHERE id = ?')) {
      const cid = Number(params[0]);
      const c = targetState.patient_emergency_contacts.find((x) => x.id === cid);
      if (c) c.is_primary = 1;
      return [{ affectedRows: c ? 1 : 0 }];
    }

    if (sql.startsWith('INSERT INTO patient_emergency_contacts')) {
      const id = targetState.nextIds.patient_emergency_contacts++;
      targetState.patient_emergency_contacts.push({
        id,
        patient_id: Number(params[0]),
        full_name: params[1],
        relationship: params[2],
        phone: params[3],
        alt_phone: params[4],
        address: params[5],
        is_primary: Number(params[6]),
        notes: params[7],
        created_by: params[8],
        created_at: new Date().toISOString(),
        updated_at: null,
      });
      return [{ insertId: id }];
    }

    if (sql.startsWith('UPDATE patient_emergency_contacts SET full_name = ?')) {
      const cid = Number(params[7]);
      const pid = Number(params[8]);
      const c = targetState.patient_emergency_contacts.find((x) => x.id === cid && x.patient_id === pid);
      if (c) {
        c.full_name = params[0];
        c.relationship = params[1];
        c.phone = params[2];
        c.alt_phone = params[3];
        c.address = params[4];
        c.is_primary = Number(params[5]);
        c.notes = params[6];
        c.updated_at = new Date().toISOString();
      }
      return [{ affectedRows: c ? 1 : 0 }];
    }

    if (sql.startsWith('DELETE FROM patient_emergency_contacts WHERE id = ? AND patient_id = ?')) {
      const cid = Number(params[0]);
      const pid = Number(params[1]);
      targetState.patient_emergency_contacts = targetState.patient_emergency_contacts.filter(
        (c) => !(c.id === cid && c.patient_id === pid)
      );
      return [{ affectedRows: 1 }];
    }

    // Patient History sub-queries
    if (sql.includes('FROM visits v') && sql.includes('WHERE v.patient_id = ?') && !sql.includes('LIMIT ? OFFSET ?')) {
      const pid = Number(params[0]);
      return [
        targetState.visits
          .filter((v) => v.patient_id === pid)
          .slice()
          .sort((a, b) => b.id - a.id)
          .map((v) => {
            const vq = targetState.visit_queues.find((q) => q.visit_id === v.id);
            const dept = vq ? targetState.departments.find((d) => d.id === vq.department_id) : null;
            const doc = vq ? targetState.users.find((u) => u.id === vq.assigned_doctor_id) : null;
            const asg = vq ? targetState.users.find((u) => u.id === vq.assigned_by) : null;
            const srv = v.service_id ? targetState.services.find((s) => s.id === v.service_id) : null;
            return {
              ...v,
              service_name: srv ? srv.name : null,
              payer_type: v.payer_type || 'self_pay',
              queue_number: vq ? vq.queue_number : null,
              queue_status: vq ? vq.queue_status : null,
              visit_source: vq ? vq.visit_source : 'walk_in',
              department_id: vq ? vq.department_id : null,
              department_name: dept ? dept.name : null,
              assigned_doctor_id: vq ? vq.assigned_doctor_id : null,
              assigned_doctor_name: doc ? doc.full_name : null,
              assigned_by: vq ? vq.assigned_by || null : null,
              assigned_by_name: asg ? asg.full_name : null,
              assigned_at: vq ? vq.assigned_at || null : null,
              admitted_by_name: null,
              triage_count: targetState.triage.filter((t) => t.visit_id === v.id).length,
              consultation_count: targetState.consultations.filter((c) => c.visit_id === v.id).length,
            };
          }),
      ];
    }
    if (sql.includes('FROM triage t') && sql.includes('WHERE v.patient_id = ?')) {
      const pid = Number(params[0]);
      const patVisitIds = new Set(targetState.visits.filter((v) => v.patient_id === pid).map((v) => v.id));
      return [
        targetState.triage
          .filter((t) => patVisitIds.has(t.visit_id))
          .slice()
          .sort((a, b) => b.id - a.id)
          .map((t) => {
            const v = targetState.visits.find((x) => x.id === t.visit_id);
            const nurse = targetState.users.find((u) => u.id === t.nurse_id);
            const doc = targetState.users.find((u) => u.id === t.sent_to_doctor_id);
            const refDept = targetState.departments.find((d) => d.id === t.referred_department_id);
            return {
              ...t,
              visit_no: v ? v.visit_no : null,
              nurse_name: nurse ? nurse.full_name : null,
              sent_to_doctor_name: doc ? doc.full_name : null,
              referred_department_name: refDept ? refDept.name : null,
            };
          }),
      ];
    }
    if (sql.includes('FROM appointments a') && sql.includes('WHERE a.patient_id = ?')) {
      const pid = Number(params[0]);
      return [
        targetState.appointments
          .filter((a) => a.patient_id === pid)
          .map((a) => {
            const dept = targetState.departments.find((d) => d.id === a.department_id);
            const doc = targetState.users.find((u) => u.id === a.doctor_id);
            const srv = targetState.services.find((s) => s.id === a.service_id);
            return {
              ...a,
              department_name: dept ? dept.name : null,
              doctor_name: doc ? doc.full_name : null,
              service_name: srv ? srv.name : null,
            };
          }),
      ];
    }
    if (sql.includes('FROM admissions adm') && sql.includes('WHERE adm.patient_id = ?')) {
      const pid = Number(params[0]);
      return [
        targetState.admissions
          .filter((adm) => adm.patient_id === pid)
          .map((adm) => {
            const bed = targetState.beds.find((b) => b.id === adm.bed_id);
            const ward = bed ? targetState.wards.find((w) => w.id === bed.ward_id) : null;
            return {
              id: adm.id,
              status: adm.status,
              admitted_at: adm.admitted_at,
              bed_number: bed ? bed.bed_number : null,
              ward_name: ward ? ward.ward_name : null,
              ward_type: ward ? ward.ward_type : null,
            };
          }),
      ];
    }
    if (sql.includes('FROM prescriptions pr') && sql.includes('WHERE v.patient_id = ?')) {
      const pid = Number(params[0]);
      const patVisitIds = new Set(targetState.visits.filter((v) => v.patient_id === pid).map((v) => v.id));
      return [
        targetState.prescriptions
          .filter((pr) => patVisitIds.has(pr.visit_id))
          .slice()
          .sort((a, b) => b.id - a.id)
          .map((pr) => {
            const v = targetState.visits.find((x) => x.id === pr.visit_id);
            const dr = targetState.drugs.find((d) => d.id === pr.drug_id) || {};
            const doc = targetState.users.find((u) => u.id === pr.prescribed_by);
            const disp = pr.dispensed_by ? targetState.users.find((u) => u.id === pr.dispensed_by) : null;
            return {
              id: pr.id,
              visit_id: pr.visit_id,
              visit_no: v ? v.visit_no : null,
              drug_name: dr.name || null,
              drug_unit: dr.unit || null,
              dose: pr.dose,
              frequency: pr.frequency,
              duration_days: pr.duration_days,
              quantity: pr.quantity,
              dispensed_quantity: Number(pr.dispensed_quantity || 0),
              remaining_quantity: Math.max(0, Number(pr.quantity) - Number(pr.dispensed_quantity || 0)),
              status: pr.status,
              dispensed_at: pr.dispensed_at || null,
              created_at: pr.created_at,
              prescribed_by_name: doc ? doc.full_name : null,
              dispensed_by_name: disp ? disp.full_name : null,
            };
          }),
      ];
    }
    if (sql.includes('FROM service_orders so') && sql.includes('WHERE v.patient_id = ?')) {
      const pid = Number(params[0]);
      const patVisitIds = new Set(targetState.visits.filter((v) => v.patient_id === pid).map((v) => v.id));
      return [
        targetState.service_orders
          .filter((so) => patVisitIds.has(so.visit_id))
          .slice()
          .sort((a, b) => b.id - a.id)
          .map((so) => {
            const v = targetState.visits.find((x) => x.id === so.visit_id);
            const s = targetState.services.find((x) => x.id === so.service_id) || {};
            const dr = targetState.diagnostic_reports.find((r) => r.service_order_id === so.id) || null;
            const released = !dr || dr.result_status === 'released';
            return {
              id: so.id,
              visit_id: so.visit_id,
              visit_no: v ? v.visit_no : null,
              service_name: s.name || null,
              service_category: s.service_type || null,
              quantity: so.quantity,
              status: so.status,
              priority: so.priority || 'routine',
              workflow_stage: so.workflow_stage || 'pending',
              result_text: released ? (so.result_text || null) : null,
              result_at: released ? (so.result_at || null) : null,
              abnormal_flag: dr && dr.result_status === 'released' ? dr.abnormal_flag : null,
              numeric_value: dr && dr.result_status === 'released' ? dr.numeric_value : null,
              unit: dr && dr.result_status === 'released' ? dr.unit : null,
              reference_range: dr && dr.result_status === 'released' ? dr.reference_range : null,
              impression: dr && dr.result_status === 'released' ? dr.impression : null,
              created_at: so.created_at,
            };
          }),
      ];
    }
    if (sql.includes('FROM patient_insurances pi') && sql.includes('WHERE pi.patient_id = ?') && !sql.includes('INNER JOIN patients p')) {
      const insuranceDetailsRestricted = sql.includes('NULL AS card_number');
      return [
        targetState.patient_insurances
          .filter((pi) => pi.patient_id === Number(params[0]))
          .map((pi) => {
            const ins = targetState.insurers.find((x) => x.id === pi.insurer_id) || {};
            return {
              ...pi,
              ...(insuranceDetailsRestricted
                ? {
                    card_number: null,
                    policy_number: null,
                    principal_name: null,
                    principal_member_number: null,
                    relationship_to_principal: null,
                    dependant_number: null,
                    valid_from: null,
                    valid_to: null,
                    amount_limit: null,
                  }
                : {}),
              insurer_name: ins.name || null,
              copay_percent: ins.copay_percent ?? 0,
              coverage_percent: Math.max(0, 100 - Number(ins.copay_percent ?? 0)),
            };
          }),
      ];
    }
    if (sql.includes('FROM patient_documents') && sql.includes('WHERE patient_id = ?')) {
      return [[]];
    }
    if (sql.includes('FROM invoices i INNER JOIN visits v') && sql.includes('WHERE v.patient_id = ?')) {
      const pid = Number(params[0]);
      const visitIds = new Set(targetState.visits.filter((v) => v.patient_id === pid).map((v) => v.id));
      return [
        targetState.invoices
          .filter((inv) => visitIds.has(inv.visit_id))
          .map((inv) => {
            const v = targetState.visits.find((x) => x.id === inv.visit_id);
            return { ...inv, visit_no: v ? v.visit_no : null };
          }),
      ];
    }

    // 15. Phase B — Visits, Reception Queues & Nursing Triage queries
    if (sql.includes('FROM departments WHERE is_active = 1')) {
      return [targetState.departments.filter((d) => Number(d.is_active) === 1)];
    }

    if (
      sql.includes("LOWER(r.name) IN ('doctor', 'clinical_director')") &&
      !sql.includes('WHERE u.id = ?')
    ) {
      const docRoleIds = new Set(
        targetState.roles
          .filter((r) => ['doctor', 'clinical_director'].includes(String(r.name).toLowerCase()))
          .map((r) => r.id)
      );
      const docUserIds = new Set(
        targetState.user_roles.filter((ur) => docRoleIds.has(ur.role_id)).map((ur) => ur.user_id)
      );
      return [
        targetState.users
          .filter((u) => Number(u.is_active) === 1 && docUserIds.has(u.id))
          .map((u) => ({ id: u.id, full_name: u.full_name, department_id: u.department_id })),
      ];
    }

    if (sql.includes('FROM appointments a') && sql.includes("a.status IN ('scheduled', 'confirmed')")) {
      const linkedApptIds = new Set(targetState.visit_queues.map((vq) => vq.appointment_id).filter(Boolean));
      const pid = sql.includes('a.patient_id = ?') ? Number(params[0]) : null;
      return [
        targetState.appointments
          .filter(
            (a) =>
              ['scheduled', 'confirmed'].includes(a.status) &&
              !linkedApptIds.has(a.id) &&
              (!pid || a.patient_id === pid)
          )
          .map((a) => {
            const p = targetState.patients.find((x) => x.id === a.patient_id);
            const d = targetState.departments.find((x) => x.id === a.department_id);
            const doc = targetState.users.find((x) => x.id === a.doctor_id);
            return {
              ...a,
              patient_no: p ? p.patient_no : null,
              patient_name: p ? p.full_name : null,
              department_name: d ? d.name : null,
              doctor_name: doc ? doc.full_name : null,
            };
          }),
      ];
    }

    if (sql.includes("WHERE patient_id = ? AND status IN ('pending', 'in_progress')")) {
      const pid = Number(params[0]);
      return [
        targetState.visits.filter(
          (v) => v.patient_id === pid && ['pending', 'in_progress'].includes(v.status)
        ),
      ];
    }

    if (sql.includes('SELECT id, rhic_code, ichi_code, speciality, name, service_type FROM services')) {
      return [targetState.services];
    }
    if (sql.includes('SELECT id FROM services WHERE id = ?')) {
      return [targetState.services.filter((s) => s.id === Number(params[0]))];
    }
    if (sql.includes('FROM patient_insurances pi INNER JOIN insurers ins') && !sql.includes('INNER JOIN patients p') && !sql.includes('ins.copay_percent')) {
      return [targetState.patient_insurances];
    }
    if (sql.includes('SELECT id, appointment_no, patient_id, department_id, doctor_id, service_id, status FROM appointments WHERE id = ?') || sql.includes('SELECT id, patient_id, department_id, doctor_id, service_id, status FROM appointments WHERE id = ?')) {
      const aid = Number(params[0]);
      return [targetState.appointments.filter((a) => a.id === aid)];
    }

    if (sql.includes('SELECT id, visit_id FROM visit_queues WHERE appointment_id = ?')) {
      const aid = Number(params[0]);
      return [targetState.visit_queues.filter((vq) => vq.appointment_id === aid)];
    }

    if (sql.startsWith("UPDATE appointments SET status = 'checked_in' WHERE id = ?")) {
      const aid = Number(params[0]);
      const a = targetState.appointments.find((x) => x.id === aid);
      if (a) a.status = 'checked_in';
      return [{ affectedRows: a ? 1 : 0 }];
    }

    if (sql.includes('SELECT id, patient_insurance_id') || (sql.includes('FROM patient_insurances WHERE id = ?') && !sql.includes('FOR UPDATE'))) {
      return [targetState.patient_insurances.filter((pi) => pi.id === Number(params[0]))];
    }

    if (sql.startsWith('INSERT INTO visits (')) {
      const id = targetState.nextIds.visits++;
      targetState.visits.push({
        id,
        visit_no: params[0],
        patient_id: Number(params[1]),
        patient_insurance_id: params[2] ?? null,
        service_id: params[3] ?? null,
        payer_type: params[4] || 'self_pay',
        tariff_level: Number(params[5] || 1),
        payment_gate_enforced: Number(params[6] || 0),
        visit_type: params[7],
        is_new_case: Number(params[8]),
        status: params[9],
        admitted_by: null,
        admitted_at: null,
        bed_no: null,
        discharge_status: null,
        discharged_at: null,
        reopened_count: 0,
        created_by: Number(params[10]),
        created_at: new Date().toISOString(),
        facility_id: null,
      });
      return [{ insertId: id }];
    }

    if (sql.startsWith('INSERT INTO visit_queues (')) {
      const id = targetState.nextIds.visit_queues++;
      targetState.visit_queues.push({
        id,
        visit_id: Number(params[0]),
        patient_id: Number(params[1]),
        appointment_id: params[2] ?? null,
        department_id: params[3] ?? null,
        assigned_doctor_id: params[4] ?? null,
        handoff_notes: params[5] ?? null,
        assigned_by: Number(params[6]),
        assigned_at: new Date().toISOString(),
        visit_source: params[7],
        queue_number: params[8],
        queue_status: params[9],
        checked_in_at: new Date().toISOString(),
        triage_started_at: null,
        triaged_at: null,
        received_by_doctor_at: null,
        updated_by: Number(params[10]),
        created_at: new Date().toISOString(),
      });
      return [{ insertId: id }];
    }

    if (sql.includes('SELECT COUNT(*) AS total FROM visits v')) {
      let list = [...targetState.visits];
      let idx = 0;
      if (sql.includes('v.visit_no LIKE ?')) {
        const pat = params[idx];
        idx += 4;
        list = list.filter((v) => {
          const vq = targetState.visit_queues.find((q) => q.visit_id === v.id);
          const p = targetState.patients.find((x) => x.id === v.patient_id);
          return (
            likeMatches(v.visit_no, pat) ||
            likeMatches(vq?.queue_number || '', pat) ||
            likeMatches(p?.patient_no || '', pat) ||
            likeMatches(p?.full_name || '', pat)
          );
        });
      }
      if (sql.includes('v.status = ?')) {
        const st = params[idx++];
        list = list.filter((v) => v.status === st);
      }
      if (sql.includes("v.status IN ('pending', 'in_progress')")) {
        list = list.filter((v) => ['pending', 'in_progress'].includes(v.status));
      }
      if (sql.includes('vq.queue_status = ?')) {
        const qst = params[idx++];
        list = list.filter((v) => targetState.visit_queues.find((q) => q.visit_id === v.id)?.queue_status === qst);
      }
      if (sql.includes('v.visit_type = ?')) {
        const vt = params[idx++];
        list = list.filter((v) => v.visit_type === vt);
      }
      if (sql.includes('vq.department_id = ?')) {
        const did = Number(params[idx++]);
        list = list.filter((v) => targetState.visit_queues.find((q) => q.visit_id === v.id)?.department_id === did);
      }
      if (sql.includes('vq.visit_source = ?')) {
        const vs = params[idx++];
        list = list.filter((v) => targetState.visit_queues.find((q) => q.visit_id === v.id)?.visit_source === vs);
      }
      if (sql.includes('v.patient_id = ?')) {
        const pid = Number(params[idx++]);
        list = list.filter((v) => v.patient_id === pid);
      }
      return [[{ total: list.length }]];
    }

    if (sql.includes('FROM visits v INNER JOIN patients p') && sql.includes('LIMIT ? OFFSET ?')) {
      let list = [...targetState.visits];
      let idx = 0;
      if (sql.includes('v.visit_no LIKE ?')) {
        const pat = params[idx];
        idx += 4;
        list = list.filter((v) => {
          const vq = targetState.visit_queues.find((q) => q.visit_id === v.id);
          const p = targetState.patients.find((x) => x.id === v.patient_id);
          return (
            likeMatches(v.visit_no, pat) ||
            likeMatches(vq?.queue_number || '', pat) ||
            likeMatches(p?.patient_no || '', pat) ||
            likeMatches(p?.full_name || '', pat)
          );
        });
      }
      if (sql.includes('v.status = ?')) {
        const st = params[idx++];
        list = list.filter((v) => v.status === st);
      }
      if (sql.includes("v.status IN ('pending', 'in_progress')")) {
        list = list.filter((v) => ['pending', 'in_progress'].includes(v.status));
      }
      if (sql.includes('vq.queue_status = ?')) {
        const qst = params[idx++];
        list = list.filter((v) => targetState.visit_queues.find((q) => q.visit_id === v.id)?.queue_status === qst);
      }
      if (sql.includes('v.visit_type = ?')) {
        const vt = params[idx++];
        list = list.filter((v) => v.visit_type === vt);
      }
      if (sql.includes('vq.department_id = ?')) {
        const did = Number(params[idx++]);
        list = list.filter((v) => targetState.visit_queues.find((q) => q.visit_id === v.id)?.department_id === did);
      }
      if (sql.includes('vq.visit_source = ?')) {
        const vs = params[idx++];
        list = list.filter((v) => targetState.visit_queues.find((q) => q.visit_id === v.id)?.visit_source === vs);
      }
      if (sql.includes('v.patient_id = ?')) {
        const pid = Number(params[idx++]);
        list = list.filter((v) => v.patient_id === pid);
      }
      const limit = Number(params[idx++]);
      const offset = Number(params[idx++]);
      const rows = list
        .slice()
        .sort((a, b) => {
          const aAct = ['pending', 'in_progress'].includes(a.status) ? 0 : 1;
          const bAct = ['pending', 'in_progress'].includes(b.status) ? 0 : 1;
          return aAct - bAct || b.id - a.id;
        })
        .slice(offset, offset + limit)
        .map((v) => {
          const p = targetState.patients.find((x) => x.id === v.patient_id) || {};
          const vq = targetState.visit_queues.find((q) => q.visit_id === v.id) || {};
          const a = targetState.appointments.find((x) => x.id === vq.appointment_id);
          const d = targetState.departments.find((x) => x.id === vq.department_id);
          const doc = targetState.users.find((x) => x.id === vq.assigned_doctor_id);
          const asg = targetState.users.find((x) => x.id === vq.assigned_by);
          const cre = targetState.users.find((x) => x.id === v.created_by);
          const srv = v.service_id ? targetState.services.find((s) => s.id === v.service_id) : null;
          const trs = targetState.triage.filter((t) => t.visit_id === v.id);
          const urgCat = trs.some((t) => t.urgency_category === 'emergency')
            ? 'emergency'
            : trs.some((t) => t.urgency_category === 'urgent' || Number(t.urgent) === 1)
            ? 'urgent'
            : 'routine';
          return {
            ...v,
            service_name: srv ? srv.name : null,
            payer_type: v.payer_type || 'self_pay',
            patient_no: p.patient_no,
            patient_name: p.full_name,
            patient_sex: p.sex,
            patient_dob: p.date_of_birth,
            patient_phone: p.phone,
            patient_allergies: p.allergies,
            patient_chronic_diseases: p.chronic_diseases,
            patient_blood_group: p.blood_group,
            queue_id: vq.id || null,
            queue_number: vq.queue_number || null,
            queue_status: vq.queue_status || null,
            visit_source: vq.visit_source || 'walk_in',
            appointment_id: vq.appointment_id || null,
            appointment_no: a ? a.appointment_no : null,
            appointment_date: a ? a.appointment_date : null,
            appointment_time: a ? a.appointment_time : null,
            department_id: vq.department_id || null,
            department_name: d ? d.name : null,
            assigned_doctor_id: vq.assigned_doctor_id || null,
            assigned_doctor_name: doc ? doc.full_name : null,
            handoff_notes: vq.handoff_notes || null,
            assigned_by: vq.assigned_by || null,
            assigned_by_name: asg ? asg.full_name : null,
            assigned_at: vq.assigned_at || null,
            checked_in_at: vq.checked_in_at || null,
            triage_started_at: vq.triage_started_at || null,
            triaged_at: vq.triaged_at || null,
            received_by_doctor_at: vq.received_by_doctor_at || null,
            created_by_name: cre ? cre.full_name : null,
            triage_count: trs.length,
            latest_triage_urgent: trs.some((t) => Number(t.urgent) === 1) ? 1 : 0,
            latest_triage_urgency_category: urgCat,
            latest_triage_at: trs.length > 0 ? trs[trs.length - 1].created_at : null,
          };
        });
      return [rows];
    }

    if (sql.includes('GROUP BY vq.queue_status')) {
      const counts = {};
      for (const v of targetState.visits) {
        if (['pending', 'in_progress'].includes(v.status)) {
          const vq = targetState.visit_queues.find((q) => q.visit_id === v.id);
          if (vq?.queue_status) {
            counts[vq.queue_status] = (counts[vq.queue_status] || 0) + 1;
          }
        }
      }
      return [Object.entries(counts).map(([queue_status, cnt]) => ({ queue_status, cnt }))];
    }

    if (sql.includes('FROM visits v INNER JOIN patients p') && sql.includes('WHERE v.id = ?')) {
      const vid = Number(params[0]);
      const v = targetState.visits.find((x) => x.id === vid);
      if (!v) return [[]];
      const p = targetState.patients.find((x) => x.id === v.patient_id) || {};
      const vq = targetState.visit_queues.find((q) => q.visit_id === v.id) || {};
      const a = targetState.appointments.find((x) => x.id === vq.appointment_id);
      const d = targetState.departments.find((x) => x.id === vq.department_id);
      const doc = targetState.users.find((x) => x.id === vq.assigned_doctor_id);
      const asg = targetState.users.find((x) => x.id === vq.assigned_by);
      const cre = targetState.users.find((x) => x.id === v.created_by);
      const srv = v.service_id ? targetState.services.find((s) => s.id === v.service_id) : null;
      return [[{
        ...v,
        service_name: srv ? srv.name : null,
        payer_type: v.payer_type || 'self_pay',
        patient_no: p.patient_no,
        patient_name: p.full_name,
        patient_sex: p.sex,
        patient_dob: p.date_of_birth,
        patient_phone: p.phone,
        patient_allergies: p.allergies,
        patient_chronic_diseases: p.chronic_diseases,
        patient_blood_group: p.blood_group,
        queue_id: vq.id || null,
        queue_number: vq.queue_number || null,
        queue_status: vq.queue_status || null,
        visit_source: vq.visit_source || 'walk_in',
        appointment_id: vq.appointment_id || null,
        appointment_no: a ? a.appointment_no : null,
        appointment_date: a ? a.appointment_date : null,
        appointment_time: a ? a.appointment_time : null,
        department_id: vq.department_id || null,
        department_name: d ? d.name : null,
        assigned_doctor_id: vq.assigned_doctor_id || null,
        assigned_doctor_name: doc ? doc.full_name : null,
        handoff_notes: vq.handoff_notes || null,
        assigned_by: vq.assigned_by || null,
        assigned_by_name: asg ? asg.full_name : null,
        assigned_at: vq.assigned_at || null,
        checked_in_at: vq.checked_in_at || null,
        triage_started_at: vq.triage_started_at || null,
        triaged_at: vq.triaged_at || null,
        received_by_doctor_at: vq.received_by_doctor_at || null,
        created_by_name: cre ? cre.full_name : null,
      }]];
    }

    if (sql.includes('SELECT COUNT(*) AS triage_count FROM triage WHERE visit_id = ?')) {
      const vid = Number(params[0]);
      return [[{ triage_count: targetState.triage.filter((t) => t.visit_id === vid).length }]];
    }

    if (sql.includes('FROM triage t') && sql.includes('WHERE t.visit_id = ?')) {
      const vid = Number(params[0]);
      return [
        targetState.triage
          .filter((t) => t.visit_id === vid)
          .slice()
          .sort((a, b) => b.id - a.id)
          .map((t) => {
            const nurse = targetState.users.find((u) => u.id === t.nurse_id);
            const doc = targetState.users.find((u) => u.id === t.sent_to_doctor_id);
            const refDept = targetState.departments.find((d) => d.id === t.referred_department_id);
            return {
              ...t,
              nurse_name: nurse ? nurse.full_name : null,
              sent_to_doctor_name: doc ? doc.full_name : null,
              referred_department_name: refDept ? refDept.name : null,
            };
          }),
      ];
    }

    if (/^SELECT [^;]*FROM visits WHERE id = \? FOR UPDATE$/i.test(sql)) {
      const vid = Number(params[0]);
      return [targetState.visits.filter((v) => v.id === vid)];
    }

    if (sql.includes('FROM visit_queues WHERE visit_id = ? FOR UPDATE')) {
      const vid = Number(params[0]);
      return [targetState.visit_queues.filter((vq) => vq.visit_id === vid)];
    }

    if (sql.startsWith('UPDATE visit_queues SET queue_status = ?')) {
      if (sql.includes('WHERE visit_id = ?')) {
        const vid = Number(params[params.length - 1]);
        const q = targetState.visit_queues.find((x) => x.visit_id === vid);
        if (q) {
          q.queue_status = params[0];
          q.department_id = params[1];
          q.assigned_doctor_id = params[2];
          q.handoff_notes = params[3] ?? null;
          q.updated_by = params[4];
          if (sql.includes('assigned_by = ?')) {
            q.assigned_by = Number(params[5]);
            q.assigned_at = new Date().toISOString();
          }
          if (params[0] === 'in_consultation' && !q.received_by_doctor_at) {
            q.received_by_doctor_at = new Date().toISOString();
          }
        }
        return [{ affectedRows: q ? 1 : 0 }];
      } else {
        const qid = Number(params[params.length - 1]);
        const q = targetState.visit_queues.find((x) => x.id === qid);
        if (q) {
          if (sql.includes('assigned_by = ?')) {
            q.queue_status = params[0];
            q.department_id = params[1];
            q.assigned_doctor_id = params[2];
            q.assigned_by = Number(params[3]);
            q.assigned_at = new Date().toISOString();
            q.updated_by = params[4];
          } else {
            q.queue_status = params[0];
            q.assigned_doctor_id = params[1];
            q.updated_by = params[2];
          }
          q.triaged_at = new Date().toISOString();
        }
        return [{ affectedRows: q ? 1 : 0 }];
      }
    }

    if (sql.startsWith("UPDATE visits SET status = 'in_progress' WHERE id = ?")) {
      const v = targetState.visits.find((x) => x.id === Number(params[0]));
      if (v) v.status = 'in_progress';
      return [{ affectedRows: v ? 1 : 0 }];
    }

    if (sql.startsWith('UPDATE visits SET status = ?')) {
      const v = targetState.visits.find((x) => x.id === Number(params[1]));
      if (v) {
        v.status = params[0];
        if (params[0] === 'completed' && !v.discharged_at) {
          v.discharge_status = v.discharge_status || 'recovered';
          v.discharged_at = new Date().toISOString();
        }
      }
      return [{ affectedRows: v ? 1 : 0 }];
    }

    if (sql.startsWith('INSERT INTO triage (')) {
      const id = targetState.nextIds.triage++;
      targetState.triage.push({
        id,
        visit_id: Number(params[0]),
        nurse_id: Number(params[1]),
        bp_systolic: params[2],
        bp_diastolic: params[3],
        heart_rate: params[4],
        resp_rate: params[5],
        temperature: params[6],
        spo2: params[7],
        weight_kg: params[8],
        height_cm: params[9],
        pain_score: params[10],
        presenting_symptoms: params[11],
        notes: params[12],
        sent_to_doctor_id: params[13],
        referred_department_id: params[14],
        urgent: Number(params[15]),
        urgency_category: params[16] || 'routine',
        created_at: new Date().toISOString(),
      });
      return [{ insertId: id }];
    }

    // 16. Phase C & Milestone 6F — Doctor Consultation, Diagnoses, Prescriptions & Service Orders queries
    if (sql.includes('FROM diagnoses WHERE is_active = 1')) {
      let rows = targetState.diagnoses.filter((d) => Number(d.is_active) === 1);
      if (sql.includes('name LIKE ?') && params.length >= 1) {
        const pat = params[0];
        rows = rows.filter(
          (d) =>
            likeMatches(d.name, pat) ||
            likeMatches(d.category || '', pat) ||
            likeMatches(d.icd11_code || '', pat) ||
            likeMatches(d.hmis_group || '', pat)
        );
      }
      return [rows];
    }
    if (sql.includes('FROM diagnoses WHERE id = ?')) {
      return [targetState.diagnoses.filter((d) => d.id === Number(params[0]))];
    }
    if (sql.includes('FROM drugs ORDER BY')) {
      return [targetState.drugs];
    }
    if (sql.includes('FROM drugs WHERE id = ?')) {
      return [targetState.drugs.filter((d) => d.id === Number(params[0]))];
    }
    if (sql.includes('FROM services s WHERE s.id = ?')) {
      const s = targetState.services.find((x) => x.id === Number(params[0]));
      return [s ? [{ ...s, unit_price: 0 }] : []];
    }
    if (sql.includes('FROM services s ORDER BY')) {
      return [targetState.services.map((s) => ({ ...s, unit_price: 0 }))];
    }
    if (sql.includes('FROM visits v INNER JOIN patients p INNER JOIN visit_queues vq')) {
      let list = [...targetState.visits];
      let idx = 0;
      if (sql.includes('vq.queue_status = ?')) {
        const qs = params[idx++];
        list = list.filter((v) => targetState.visit_queues.find((q) => q.visit_id === v.id)?.queue_status === qs);
      } else if (sql.includes("vq.queue_status IN ('awaiting_doctor'")) {
        list = list.filter((v) => {
          const qs = targetState.visit_queues.find((q) => q.visit_id === v.id)?.queue_status;
          return ['awaiting_doctor', 'in_consultation', 'waiting_triage', 'in_triage', 'checked_in'].includes(qs);
        });
      }
      if (sql.includes('v.visit_no LIKE ?')) {
        const pat = params[idx];
        idx += 4;
        list = list.filter((v) => {
          const p = targetState.patients.find((x) => x.id === v.patient_id);
          return likeMatches(v.visit_no, pat) || likeMatches(p?.patient_no || '', pat) || likeMatches(p?.full_name || '', pat);
        });
      }
      if (sql.includes('vq.department_id = ?')) {
        const did = Number(params[idx++]);
        list = list.filter((v) => targetState.visit_queues.find((q) => q.visit_id === v.id)?.department_id === did);
      }
      if (sql.includes('SELECT COUNT(*) AS total FROM visits v')) {
        return [[{ total: list.length }]];
      }
      const limit = Number(params[idx++]);
      const offset = Number(params[idx++]);
      const rows = list.slice(offset, offset + limit).map((v) => {
        const p = targetState.patients.find((x) => x.id === v.patient_id) || {};
        const vq = targetState.visit_queues.find((q) => q.visit_id === v.id) || {};
        const d = targetState.departments.find((x) => x.id === vq.department_id);
        const doc = targetState.users.find((u) => u.id === vq.assigned_doctor_id);
        return {
          ...v,
          patient_no: p.patient_no,
          patient_name: p.full_name,
          patient_sex: p.sex,
          patient_dob: p.date_of_birth,
          patient_blood_group: p.blood_group,
          patient_allergies: p.allergies,
          patient_chronic_diseases: p.chronic_diseases,
          queue_number: vq.queue_number,
          queue_status: vq.queue_status,
          visit_source: vq.visit_source,
          department_id: vq.department_id,
          department_name: d ? d.name : null,
          assigned_doctor_id: vq.assigned_doctor_id,
          assigned_doctor_name: doc ? doc.full_name : null,
          triaged_at: vq.triaged_at,
          triage_count: targetState.triage.filter((t) => t.visit_id === v.id).length,
          urgent_flagged: targetState.triage.some((t) => t.visit_id === v.id && Number(t.urgent) === 1) ? 1 : 0,
          consultation_count: targetState.consultations.filter((c) => c.visit_id === v.id).length,
          prescription_count: targetState.prescriptions.filter((pr) => pr.visit_id === v.id && pr.status !== 'cancelled').length,
          order_count: targetState.service_orders.filter((so) => so.visit_id === v.id && so.status !== 'cancelled').length,
        };
      });
      return [rows];
    }

    if (sql.includes('FROM visits v LEFT JOIN visit_queues vq ON vq.visit_id = v.id LEFT JOIN departments d ON d.id = vq.department_id WHERE v.patient_id = ? AND v.id <> ?')) {
      const pid = Number(params[0]);
      const excludeVid = Number(params[1]);
      return [
        targetState.visits
          .filter((v) => v.patient_id === pid && v.id !== excludeVid)
          .map((v) => {
            const vq = targetState.visit_queues.find((q) => q.visit_id === v.id);
            const dept = vq ? targetState.departments.find((d) => d.id === vq.department_id) : null;
            return { ...v, department_name: dept ? dept.name : null };
          }),
      ];
    }

    if (sql.includes('FROM consultations c') && sql.includes('WHERE c.id = ?')) {
      const cid = Number(params[0]);
      const c = targetState.consultations.find((x) => x.id === cid);
      if (!c) return [[]];
      const v = targetState.visits.find((x) => x.id === c.visit_id) || {};
      return [[{ id: c.id, visit_id: c.visit_id, patient_id: v.patient_id }]];
    }

    if (sql.includes('FROM consultations c') && sql.includes('WHERE c.visit_id = ?') && !sql.includes('active_bill_key')) {
      const vid = Number(params[0]);
      return [
        targetState.consultations
          .filter((c) => c.visit_id === vid)
          .slice()
          .sort((a, b) => b.id - a.id)
          .map((c) => {
            const doc = targetState.users.find((u) => u.id === c.doctor_id);
            const fin = c.finalized_by ? targetState.users.find((u) => u.id === c.finalized_by) : null;
            const amd = c.last_amended_by ? targetState.users.find((u) => u.id === c.last_amended_by) : null;
            return {
              ...c,
              status: c.status || 'draft',
              amendment_count: Number(c.amendment_count || 0),
              doctor_name: doc ? doc.full_name : null,
              finalized_by_name: fin ? fin.full_name : null,
              last_amended_by_name: amd ? amd.full_name : null,
            };
          }),
      ];
    }

    if (sql.includes('FROM consultations c') && sql.includes('WHERE v.patient_id = ? AND v.id <> ?')) {
      const pid = Number(params[0]);
      const excludeVid = Number(params[1]);
      const vids = new Set(
        targetState.visits.filter((v) => v.patient_id === pid && v.id !== excludeVid).map((v) => v.id)
      );
      return [
        targetState.consultations
          .filter((c) => vids.has(c.visit_id))
          .slice()
          .sort((a, b) => b.id - a.id)
          .map((c) => {
            const v = targetState.visits.find((x) => x.id === c.visit_id);
            const doc = targetState.users.find((u) => u.id === c.doctor_id);
            return {
              ...c,
              status: c.status || 'draft',
              visit_no: v ? v.visit_no : null,
              doctor_name: doc ? doc.full_name : null,
            };
          }),
      ];
    }

    if (sql.includes('FROM consultations c') && sql.includes('WHERE v.patient_id = ?')) {
      const pid = Number(params[0]);
      const vids = new Set(targetState.visits.filter((v) => v.patient_id === pid).map((v) => v.id));
      return [
        targetState.consultations
          .filter((c) => vids.has(c.visit_id))
          .map((c) => {
            const v = targetState.visits.find((x) => x.id === c.visit_id);
            const doc = targetState.users.find((u) => u.id === c.doctor_id);
            const fin = c.finalized_by ? targetState.users.find((u) => u.id === c.finalized_by) : null;
            return {
              ...c,
              status: c.status || 'draft',
              amendment_count: Number(c.amendment_count || 0),
              visit_no: v ? v.visit_no : null,
              doctor_name: doc ? doc.full_name : null,
              finalized_by_name: fin ? fin.full_name : null,
            };
          }),
      ];
    }

    if (sql.includes('FROM consultation_diagnoses cd INNER JOIN diagnoses d')) {
      const cids = new Set(params.map(Number));
      return [
        targetState.consultation_diagnoses
          .filter((cd) => cids.has(cd.consultation_id))
          .map((cd) => {
            const d = targetState.diagnoses.find((x) => x.id === cd.diagnosis_id) || {};
            const u = cd.added_by ? targetState.users.find((x) => x.id === cd.added_by) : null;
            return {
              consultation_id: cd.consultation_id,
              diagnosis_id: cd.diagnosis_id,
              is_primary: cd.is_primary,
              diagnosis_type: cd.diagnosis_type || 'provisional',
              notes: cd.notes || null,
              added_by: cd.added_by || null,
              added_by_name: u ? u.full_name : null,
              created_at: cd.created_at || new Date().toISOString(),
              name: d.name,
              category: d.category,
              icd11_code: d.icd11_code,
              hmis_group: d.hmis_group,
            };
          }),
      ];
    }

    if (sql.includes('FROM consultation_amendments ca')) {
      const cids = new Set(params.map(Number));
      return [
        targetState.consultation_amendments
          .filter((ca) => cids.has(ca.consultation_id))
          .slice()
          .sort((a, b) => b.id - a.id)
          .map((ca) => {
            const u = targetState.users.find((x) => x.id === ca.amended_by);
            return {
              ...ca,
              amended_by_name: u ? u.full_name : null,
            };
          }),
      ];
    }

    if (sql.includes('SELECT id FROM consultations WHERE visit_id = ? LIMIT 1')) {
      const vid = Number(params[0]);
      return [targetState.consultations.filter((c) => c.visit_id === vid).slice(0, 1)];
    }
    if (sql.includes('FROM consultations WHERE id = ?')) {
      const cid = Number(params[0]);
      return [targetState.consultations.filter((c) => c.id === cid)];
    }

    if (sql.startsWith('INSERT INTO consultations (')) {
      const id = targetState.nextIds.consultations++;
      const status = params[14] || 'draft';
      targetState.consultations.push({
        id,
        visit_id: Number(params[0]),
        doctor_id: Number(params[1]),
        complaints: params[2],
        history_of_present_illness: params[3],
        medical_history: params[4],
        surgical_history: params[5],
        family_history: params[6],
        current_medications: params[7],
        physical_exam: params[8],
        clinical_findings: params[9],
        clinical_notes: params[10],
        assessment: params[11],
        treatment_plan: params[12],
        followup_instructions: params[13],
        status,
        finalized_by: params[15] ?? null,
        finalized_at: status === 'finalized' ? new Date().toISOString() : null,
        updated_by: Number(params[16]),
        amendment_count: 0,
        last_amended_by: null,
        last_amended_at: null,
        received_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
        updated_at: null,
      });
      return [{ insertId: id }];
    }

    if (sql.startsWith('UPDATE consultations SET complaints = ?') && sql.includes("status = 'amended'")) {
      const cid = Number(params[14]);
      const c = targetState.consultations.find((x) => x.id === cid);
      if (c) {
        c.complaints = params[0];
        c.history_of_present_illness = params[1];
        c.medical_history = params[2];
        c.surgical_history = params[3];
        c.family_history = params[4];
        c.current_medications = params[5];
        c.physical_exam = params[6];
        c.clinical_findings = params[7];
        c.clinical_notes = params[8];
        c.assessment = params[9];
        c.treatment_plan = params[10];
        c.followup_instructions = params[11];
        c.status = 'amended';
        c.amendment_count = Number(c.amendment_count || 0) + 1;
        c.last_amended_by = Number(params[12]);
        c.last_amended_at = new Date().toISOString();
        c.updated_by = Number(params[13]);
        c.updated_at = new Date().toISOString();
      }
      return [{ affectedRows: c ? 1 : 0 }];
    }

    if (sql.startsWith('UPDATE consultations SET complaints = ?')) {
      const cid = Number(params[13]);
      const c = targetState.consultations.find((x) => x.id === cid);
      if (c) {
        c.complaints = params[0];
        c.history_of_present_illness = params[1];
        c.medical_history = params[2];
        c.surgical_history = params[3];
        c.family_history = params[4];
        c.current_medications = params[5];
        c.physical_exam = params[6];
        c.clinical_findings = params[7];
        c.clinical_notes = params[8];
        c.assessment = params[9];
        c.treatment_plan = params[10];
        c.followup_instructions = params[11];
        c.updated_by = Number(params[12]);
        c.updated_at = new Date().toISOString();
      }
      return [{ affectedRows: c ? 1 : 0 }];
    }

    if (sql.startsWith("UPDATE consultations SET status = 'finalized'")) {
      const cid = Number(params[2]);
      const c = targetState.consultations.find((x) => x.id === cid);
      if (c) {
        c.status = 'finalized';
        c.finalized_by = Number(params[0]);
        c.finalized_at = new Date().toISOString();
        c.updated_by = Number(params[1]);
        c.updated_at = new Date().toISOString();
      }
      return [{ affectedRows: c ? 1 : 0 }];
    }

    if (sql.startsWith('INSERT INTO consultation_amendments (')) {
      const id = targetState.nextIds.consultation_amendments++;
      targetState.consultation_amendments.push({
        id,
        consultation_id: Number(params[0]),
        amended_by: Number(params[1]),
        reason: params[2],
        previous_snapshot: params[3],
        amended_fields: params[4],
        created_at: new Date().toISOString(),
      });
      return [{ insertId: id }];
    }

    if (sql.includes('SELECT diagnosis_id, is_primary, diagnosis_type, notes FROM consultation_diagnoses WHERE consultation_id = ? AND diagnosis_id = ?')) {
      return [
        targetState.consultation_diagnoses.filter(
          (cd) => cd.consultation_id === Number(params[0]) && cd.diagnosis_id === Number(params[1])
        ),
      ];
    }

    if (sql.includes('SELECT diagnosis_id FROM consultation_diagnoses WHERE consultation_id = ? AND diagnosis_id = ?')) {
      return [
        targetState.consultation_diagnoses.filter(
          (cd) => cd.consultation_id === Number(params[0]) && cd.diagnosis_id === Number(params[1])
        ),
      ];
    }

    if (sql.startsWith('UPDATE consultation_diagnoses SET is_primary = 0 WHERE consultation_id = ?')) {
      for (const cd of targetState.consultation_diagnoses) {
        if (cd.consultation_id === Number(params[0])) cd.is_primary = 0;
      }
      return [{ affectedRows: 1 }];
    }

    if (sql.startsWith('UPDATE consultation_diagnoses SET is_primary = ?, diagnosis_type = ?, notes = ?')) {
      const cid = Number(params[3]);
      const did = Number(params[4]);
      const cd = targetState.consultation_diagnoses.find(
        (x) => x.consultation_id === cid && x.diagnosis_id === did
      );
      if (cd) {
        cd.is_primary = Number(params[0]);
        cd.diagnosis_type = params[1];
        cd.notes = params[2];
      }
      return [{ affectedRows: cd ? 1 : 0 }];
    }

    if (sql.startsWith('INSERT INTO consultation_diagnoses')) {
      targetState.consultation_diagnoses.push({
        consultation_id: Number(params[0]),
        diagnosis_id: Number(params[1]),
        is_primary: Number(params[2]),
        diagnosis_type: params[3] || 'provisional',
        notes: params[4] || null,
        added_by: params[5] ? Number(params[5]) : null,
        created_at: new Date().toISOString(),
      });
      return [{ affectedRows: 1 }];
    }

    if (sql.startsWith('DELETE FROM consultation_diagnoses WHERE consultation_id = ? AND diagnosis_id = ?')) {
      targetState.consultation_diagnoses = targetState.consultation_diagnoses.filter(
        (cd) => !(cd.consultation_id === Number(params[0]) && cd.diagnosis_id === Number(params[1]))
      );
      return [{ affectedRows: 1 }];
    }

    if (sql.startsWith("UPDATE visit_queues SET queue_status = 'in_consultation'")) {
      const q = targetState.visit_queues.find((x) => x.id === Number(params[2]));
      if (q) {
        q.queue_status = 'in_consultation';
        if (!q.assigned_doctor_id) q.assigned_doctor_id = Number(params[0]);
        q.updated_by = Number(params[1]);
      }
      return [{ affectedRows: q ? 1 : 0 }];
    }

    if (sql.startsWith('UPDATE visit_queues SET queue_status = CASE WHEN')) {
      const q = targetState.visit_queues.find((x) => x.visit_id === Number(params[2]));
      if (q) {
        if (q.queue_status === 'awaiting_doctor') q.queue_status = 'in_consultation';
        if (!q.assigned_doctor_id) q.assigned_doctor_id = Number(params[0]);
        q.updated_by = Number(params[1]);
      }
      return [{ affectedRows: q ? 1 : 0 }];
    }

    if (sql.startsWith("UPDATE visit_queues SET queue_status = 'completed'")) {
      const q = targetState.visit_queues.find((x) => x.id === Number(params[1]));
      if (q) {
        q.queue_status = 'completed';
        q.updated_by = Number(params[0]);
      }
      return [{ affectedRows: q ? 1 : 0 }];
    }

    if (sql.startsWith("UPDATE visits SET status = 'completed'")) {
      const v = targetState.visits.find((x) => x.id === Number(params[1]));
      if (v) {
        v.status = 'completed';
        v.discharge_status = params[0];
        v.discharged_at = new Date().toISOString();
      }
      return [{ affectedRows: v ? 1 : 0 }];
    }

    if (sql.includes('FROM prescriptions pr') && sql.includes('WHERE pr.visit_id = ?')) {
      const vid = Number(params[0]);
      return [
        targetState.prescriptions
          .filter((pr) => pr.visit_id === vid)
          .slice()
          .sort((a, b) => b.id - a.id)
          .map((pr) => {
            const dr = targetState.drugs.find((d) => d.id === pr.drug_id) || {};
            const doc = targetState.users.find((u) => u.id === pr.prescribed_by);
            const disp = pr.dispensed_by ? targetState.users.find((u) => u.id === pr.dispensed_by) : null;
            const can = pr.cancelled_by ? targetState.users.find((u) => u.id === pr.cancelled_by) : null;
            const dispensingCount = targetState.prescription_dispensations.filter(
              (d) => d.prescription_id === pr.id && d.status === 'recorded'
            ).length;
            return {
              ...pr,
              dispensed_quantity: Number(pr.dispensed_quantity || 0),
              drug_code: dr.code || null,
              drug_name: dr.name || null,
              drug_unit: dr.unit || null,
              prescribed_by_name: doc ? doc.full_name : null,
              dispensed_by_name: disp ? disp.full_name : null,
              cancelled_by_name: can ? can.full_name : null,
              dispensing_count: dispensingCount,
            };
          }),
      ];
    }

    if (sql.includes('FROM prescriptions WHERE id = ?')) {
      return [targetState.prescriptions.filter((pr) => pr.id === Number(params[0]))];
    }

    if (sql.startsWith('INSERT INTO prescriptions (')) {
      const id = targetState.nextIds.prescriptions++;
      targetState.prescriptions.push({
        id,
        visit_id: Number(params[0]),
        consultation_id: params[1] ? Number(params[1]) : null,
        drug_id: Number(params[2]),
        prescribed_by: Number(params[3]),
        dose: params[4],
        frequency: params[5],
        duration_days: params[6],
        instructions: params[7] || null,
        quantity: Number(params[8]),
        dispensed_quantity: 0,
        unit_price: Number(params[9]),
        status: 'prescribed',
        dispensed_by: null,
        dispensed_at: null,
        created_at: new Date().toISOString(),
      });
      return [{ insertId: id }];
    }

    if (sql.startsWith("UPDATE prescriptions SET status = 'cancelled'")) {
      const hasReason = sql.includes('status_reason = ?');
      const idParam = hasReason ? Number(params[2]) : Number(params[1]);
      const pr = targetState.prescriptions.find((x) => x.id === idParam);
      if (pr) {
        pr.status = 'cancelled';
        if (hasReason) {
          pr.status_reason = params[0];
          pr.cancelled_by = Number(params[1]);
        } else {
          pr.cancelled_by = Number(params[0]);
        }
        pr.cancelled_at = new Date().toISOString();
      }
      return [{ affectedRows: pr ? 1 : 0 }];
    }

    if (sql.includes('dr.verification_notes') && sql.includes('WHERE so.id = ?')) {
      const oid = Number(params[0]);
      const so = targetState.service_orders.find((x) => x.id === oid);
      if (!so) return [[]];
      const v = targetState.visits.find((x) => x.id === so.visit_id) || {};
      const p = targetState.patients.find((x) => x.id === v.patient_id) || {};
      const s = targetState.services.find((x) => x.id === so.service_id) || {};
      const ord = targetState.users.find((u) => u.id === so.ordered_by);
      const dr = targetState.diagnostic_reports.find((r) => r.service_order_id === so.id) || null;
      const uEnt = dr?.entered_by ? targetState.users.find((u) => u.id === dr.entered_by) : null;
      const uVer = dr?.verified_by ? targetState.users.find((u) => u.id === dr.verified_by) : null;
      const uRel = dr?.released_by ? targetState.users.find((u) => u.id === dr.released_by) : null;
      return [[{
        ...so,
        visit_no: v.visit_no || null,
        patient_id: v.patient_id || null,
        patient_no: p.patient_no || null,
        patient_name: p.full_name || null,
        rhic_code: s.rhic_code || null,
        service_name: s.name || null,
        service_type: s.service_type || 'lab',
        ordered_by_name: ord ? ord.full_name : null,
        ordered_at: so.created_at || null,
        report_id: dr ? dr.id : null,
        result_status: dr ? dr.result_status : null,
        numeric_value: dr ? dr.numeric_value : null,
        unit: dr ? dr.unit : null,
        reference_range: dr ? dr.reference_range : null,
        abnormal_flag: dr ? dr.abnormal_flag : null,
        result_text: dr ? dr.result_text : null,
        impression: dr ? dr.impression : null,
        result_notes: dr ? dr.result_notes : null,
        scheduled_for: dr ? dr.scheduled_for : null,
        entered_by_name: uEnt ? uEnt.full_name : null,
        entered_at: dr ? dr.entered_at : null,
        verified_by_name: uVer ? uVer.full_name : null,
        verified_at: dr ? dr.verified_at : null,
        verification_notes: dr ? dr.verification_notes : null,
        released_by_name: uRel ? uRel.full_name : null,
        released_at: dr ? dr.released_at : null,
      }]];
    }

    if (
      sql.includes('FROM service_orders so') &&
      sql.includes('WHERE so.visit_id = ?') &&
      !sql.includes('resolved_unit_price') &&
      !sql.includes('AS price_level3') &&
      !sql.includes('SELECT id, payment_gate_status') &&
      !sql.includes("s.service_type = 'consultation'")
    ) {
      const vid = Number(params[0]);
      return [
        targetState.service_orders
          .filter((so) => so.visit_id === vid)
          .slice()
          .sort((a, b) => b.id - a.id)
          .map((so) => {
            const s = targetState.services.find((x) => x.id === so.service_id) || {};
            const ord = targetState.users.find((u) => u.id === so.ordered_by);
            const can = so.cancelled_by ? targetState.users.find((u) => u.id === so.cancelled_by) : null;
            const sp = targetState.lab_specimens.filter((l) => l.service_order_id === so.id).sort((a, b) => b.id - a.id)[0] || null;
            const dr = targetState.diagnostic_reports.find((r) => r.service_order_id === so.id) || null;
            const rel = dr?.released_by ? targetState.users.find((u) => u.id === dr.released_by) : null;
            const released = !dr || dr.result_status === 'released';
            return {
              ...so,
              priority: so.priority || 'routine',
              workflow_stage: so.workflow_stage || 'pending',
              rhic_code: s.rhic_code || null,
              speciality: s.speciality || null,
              service_name: s.name || null,
              service_type: s.service_type || 'other',
              ordered_by_name: ord ? ord.full_name : null,
              cancelled_by_name: can ? can.full_name : null,
              accession_no: sp ? sp.accession_no : null,
              specimen_type: sp ? sp.specimen_type : null,
              specimen_collection_status: sp ? sp.collection_status : null,
              specimen_rejection_reason: sp ? sp.rejection_reason : null,
              specimen_collected_at: sp ? sp.collected_at : null,
              result_status: dr ? dr.result_status : null,
              scheduled_for: dr ? dr.scheduled_for : null,
              released_at: dr ? dr.released_at : null,
              released_by_name: dr && dr.result_status === 'released' ? (rel ? rel.full_name : null) : null,
              result_text: released ? (so.result_text || null) : null,
              result_at: released ? (so.result_at || null) : null,
              numeric_value: dr && dr.result_status === 'released' ? dr.numeric_value : null,
              unit: dr && dr.result_status === 'released' ? dr.unit : null,
              reference_range: dr && dr.result_status === 'released' ? dr.reference_range : null,
              abnormal_flag: dr && dr.result_status === 'released' ? dr.abnormal_flag : null,
              impression: dr && dr.result_status === 'released' ? dr.impression : null,
            };
          }),
      ];
    }

    if (sql.includes('FROM service_orders WHERE id = ?')) {
      return [targetState.service_orders.filter((so) => so.id === Number(params[0]))];
    }

    if (sql.startsWith('INSERT INTO service_orders (')) {
      const id = targetState.nextIds.service_orders++;
      const isDirectDone = sql.includes("'done'") && sql.includes("'released'");
      const hasNullConsultation = sql.includes('VALUES (?, NULL,');
      targetState.service_orders.push({
        id,
        visit_id: Number(params[0]),
        consultation_id: hasNullConsultation ? null : (params[1] ? Number(params[1]) : null),
        service_id: Number(hasNullConsultation ? params[1] : params[2]),
        ordered_by: Number(hasNullConsultation ? params[2] : params[3]),
        quantity: Number(hasNullConsultation ? params[3] : params[4]),
        unit_price: Number(hasNullConsultation ? params[4] : params[5]),
        status: isDirectDone ? 'done' : 'ordered',
        priority: hasNullConsultation ? 'routine' : (params[6] || 'routine'),
        clinical_notes: (hasNullConsultation ? params[5] : params[7]) || null,
        workflow_stage: isDirectDone ? 'released' : 'pending',
        not_performed_reason: null,
        result_text: isDirectDone ? params[6] : null,
        result_by: isDirectDone ? Number(params[7]) : null,
        result_at: isDirectDone ? new Date().toISOString() : null,
        created_at: new Date().toISOString(),
      });
      return [{ insertId: id }];
    }

    if (sql.startsWith("UPDATE service_orders SET status = 'cancelled'")) {
      const hasWorkflow = sql.includes("workflow_stage = 'cancelled'");
      const so = targetState.service_orders.find((x) => x.id === Number(hasWorkflow ? params[2] : params[1]));
      if (so) {
        so.status = 'cancelled';
        if (hasWorkflow) {
          so.workflow_stage = 'cancelled';
          so.cancelled_by = Number(params[1]);
          so.cancelled_at = new Date().toISOString();
        }
        so.not_performed_reason = params[0];
      }
      return [{ affectedRows: so ? 1 : 0 }];
    }

    if (sql.includes('SET status = ?,') && sql.includes('workflow_stage = ?,') && sql.includes('not_performed_reason = ?,') && sql.includes('cancelled_by = ?')) {
      const so = targetState.service_orders.find((x) => x.id === Number(params[4]));
      if (so) {
        so.status = params[0];
        so.workflow_stage = params[1];
        so.not_performed_reason = params[2];
        so.cancelled_by = Number(params[3]);
        so.cancelled_at = new Date().toISOString();
      }
      return [{ affectedRows: so ? 1 : 0 }];
    }

    // 17. Pharmacy Management & Medication Dispensing queries
    if (sql.includes("SUM(CASE WHEN status IN ('prescribed', 'paid') THEN 1 ELSE 0 END) AS pending_count")) {
      const rxs = targetState.prescriptions;
      return [[{
        pending_count: rxs.filter((p) => ['prescribed', 'paid'].includes(p.status)).length,
        partially_dispensed_count: rxs.filter((p) => p.status === 'partially_dispensed').length,
        dispensed_count: rxs.filter((p) => p.status === 'dispensed').length,
        cancelled_count: rxs.filter((p) => p.status === 'cancelled').length,
        total_prescriptions: rxs.length,
      }]];
    }

    if (sql.includes("COUNT(*) AS dispensed_today_count")) {
      const rec = targetState.prescription_dispensations.filter((d) => d.status === 'recorded');
      return [[{
        dispensed_today_count: rec.length,
        units_dispensed_today: rec.reduce((s, d) => s + Number(d.quantity_dispensed || 0), 0),
      }]];
    }

    if (sql.includes("SUM(CASE WHEN stock_qty <= 20 THEN 1 ELSE 0 END) AS low_stock_drugs_count")) {
      return [[{
        total_drugs: targetState.drugs.length,
        low_stock_drugs_count: targetState.drugs.filter((d) => Number(d.stock_qty) <= 20).length,
      }]];
    }

    if (sql.includes("SUM(CASE WHEN pr.status IN ('prescribed', 'paid') THEN 1 ELSE 0 END) AS pending_count")) {
      const rxs = targetState.prescriptions.filter((pr) => {
        const v = targetState.visits.find((x) => x.id === pr.visit_id);
        return v && v.status !== 'cancelled';
      });
      return [[{
        pending_count: rxs.filter((p) => ['prescribed', 'paid'].includes(p.status)).length,
        partially_dispensed_count: rxs.filter((p) => p.status === 'partially_dispensed').length,
        dispensed_count: rxs.filter((p) => p.status === 'dispensed').length,
        cancelled_count: rxs.filter((p) => p.status === 'cancelled').length,
      }]];
    }

    if (sql.includes('SELECT COUNT(*) AS total FROM prescriptions pr')) {
      let list = targetState.prescriptions.filter((pr) => {
        const v = targetState.visits.find((x) => x.id === pr.visit_id);
        return v && v.status !== 'cancelled';
      });
      let idx = 0;
      if (sql.includes('p.full_name LIKE ?')) {
        const pat = params[idx];
        idx += 6;
        list = list.filter((pr) => {
          const v = targetState.visits.find((x) => x.id === pr.visit_id);
          const p = v ? targetState.patients.find((x) => x.id === v.patient_id) : null;
          const dr = targetState.drugs.find((d) => d.id === pr.drug_id);
          const doc = targetState.users.find((u) => u.id === pr.prescribed_by);
          return (
            likeMatches(p?.full_name || '', pat) ||
            likeMatches(p?.patient_no || '', pat) ||
            likeMatches(v?.visit_no || '', pat) ||
            likeMatches(dr?.name || '', pat) ||
            likeMatches(dr?.code || '', pat) ||
            likeMatches(doc?.full_name || '', pat)
          );
        });
      }
      if (sql.includes("pr.status IN ('prescribed', 'paid', 'partially_dispensed')")) {
        list = list.filter((pr) => ['prescribed', 'paid', 'partially_dispensed'].includes(pr.status));
      } else if (sql.includes('pr.status = ?')) {
        const st = params[idx++];
        list = list.filter((pr) => pr.status === st);
      }
      if (sql.includes('pr.visit_id = ?')) {
        const vid = Number(params[idx++]);
        list = list.filter((pr) => pr.visit_id === vid);
      }
      if (sql.includes('v.patient_id = ?')) {
        const pid = Number(params[idx++]);
        list = list.filter((pr) => targetState.visits.find((x) => x.id === pr.visit_id)?.patient_id === pid);
      }
      return [[{ total: list.length }]];
    }

    if (sql.includes('FROM prescriptions pr INNER JOIN visits v') && (sql.includes('WHERE pr.id = ?') || sql.includes('LIMIT ? OFFSET ?'))) {
      const enrichRx = (pr) => {
        const v = targetState.visits.find((x) => x.id === pr.visit_id) || {};
        const p = targetState.patients.find((x) => x.id === v.patient_id) || {};
        const vq = targetState.visit_queues.find((q) => q.visit_id === v.id);
        const dept = vq ? targetState.departments.find((d) => d.id === vq.department_id) : null;
        const dr = targetState.drugs.find((d) => d.id === pr.drug_id) || {};
        const doc = targetState.users.find((u) => u.id === pr.prescribed_by);
        const disp = pr.dispensed_by ? targetState.users.find((u) => u.id === pr.dispensed_by) : null;
        const can = pr.cancelled_by ? targetState.users.find((u) => u.id === pr.cancelled_by) : null;
        return {
          ...pr,
          dispensed_quantity: Number(pr.dispensed_quantity || 0),
          visit_no: v.visit_no || null,
          visit_type: v.visit_type || null,
          visit_status: v.status || null,
          department_name: dept ? dept.name : null,
          patient_id: p.id || null,
          patient_no: p.patient_no || null,
          patient_name: p.full_name || null,
          patient_sex: p.sex || null,
          patient_dob: p.date_of_birth || null,
          patient_phone: p.phone || null,
          patient_allergies: p.allergies || null,
          patient_chronic_diseases: p.chronic_diseases || null,
          drug_code: dr.code || null,
          drug_name: dr.name || null,
          drug_unit: dr.unit || null,
          drug_stock_qty: Number(dr.stock_qty || 0),
          prescribed_by_name: doc ? doc.full_name : null,
          dispensed_by_name: disp ? disp.full_name : null,
          cancelled_by_name: can ? can.full_name : null,
        };
      };

      if (sql.includes('WHERE pr.id = ?')) {
        const rid = Number(params[0]);
        return [targetState.prescriptions.filter((pr) => pr.id === rid).map(enrichRx)];
      }

      let list = targetState.prescriptions.filter((pr) => {
        const v = targetState.visits.find((x) => x.id === pr.visit_id);
        return v && v.status !== 'cancelled';
      });
      let idx = 0;
      if (sql.includes('p.full_name LIKE ?')) {
        const pat = params[idx];
        idx += 6;
        list = list.filter((pr) => {
          const v = targetState.visits.find((x) => x.id === pr.visit_id);
          const p = v ? targetState.patients.find((x) => x.id === v.patient_id) : null;
          const dr = targetState.drugs.find((d) => d.id === pr.drug_id);
          const doc = targetState.users.find((u) => u.id === pr.prescribed_by);
          return (
            likeMatches(p?.full_name || '', pat) ||
            likeMatches(p?.patient_no || '', pat) ||
            likeMatches(v?.visit_no || '', pat) ||
            likeMatches(dr?.name || '', pat) ||
            likeMatches(dr?.code || '', pat) ||
            likeMatches(doc?.full_name || '', pat)
          );
        });
      }
      if (sql.includes("pr.status IN ('prescribed', 'paid', 'partially_dispensed')")) {
        list = list.filter((pr) => ['prescribed', 'paid', 'partially_dispensed'].includes(pr.status));
      } else if (sql.includes('pr.status = ?')) {
        const st = params[idx++];
        list = list.filter((pr) => pr.status === st);
      }
      if (sql.includes('pr.visit_id = ?')) {
        const vid = Number(params[idx++]);
        list = list.filter((pr) => pr.visit_id === vid);
      }
      if (sql.includes('v.patient_id = ?')) {
        const pid = Number(params[idx++]);
        list = list.filter((pr) => targetState.visits.find((x) => x.id === pr.visit_id)?.patient_id === pid);
      }
      const limit = Number(params[idx++]);
      const offset = Number(params[idx++]);
      return [list.slice().sort((a, b) => b.id - a.id).slice(offset, offset + limit).map(enrichRx)];
    }

    if (sql.includes('SELECT id FROM prescription_dispensations WHERE prescription_id = ? AND client_request_id = ?')) {
      const rxId = Number(params[0]);
      const reqId = params[1];
      return [targetState.prescription_dispensations.filter((d) => d.prescription_id === rxId && d.client_request_id === reqId)];
    }

    if (sql.includes('SELECT * FROM prescription_dispensations WHERE id = ? FOR UPDATE')) {
      return [targetState.prescription_dispensations.filter((d) => d.id === Number(params[0]))];
    }

    if (sql.includes('SELECT COUNT(*) AS total FROM prescription_dispensations pd')) {
      let list = [...targetState.prescription_dispensations];
      let idx = 0;
      if (sql.includes('p.full_name LIKE ?')) {
        const pat = params[idx];
        idx += 6;
        list = list.filter((d) => {
          const v = targetState.visits.find((x) => x.id === d.visit_id);
          const p = v ? targetState.patients.find((x) => x.id === v.patient_id) : null;
          const dr = targetState.drugs.find((x) => x.id === d.drug_id);
          const disp = targetState.users.find((u) => u.id === d.dispensed_by);
          return (
            likeMatches(p?.full_name || '', pat) ||
            likeMatches(p?.patient_no || '', pat) ||
            likeMatches(v?.visit_no || '', pat) ||
            likeMatches(dr?.name || '', pat) ||
            likeMatches(d.batch_number || '', pat) ||
            likeMatches(disp?.full_name || '', pat)
          );
        });
      }
      if (sql.includes('pd.status = ?')) {
        const st = params[idx++];
        list = list.filter((d) => d.status === st);
      }
      if (sql.includes('pd.dispense_type = ?')) {
        const dt = params[idx++];
        list = list.filter((d) => d.dispense_type === dt);
      }
      return [[{ total: list.length }]];
    }

    if (sql.includes('FROM prescription_dispensations pd') && !sql.includes('WHERE pr.visit_id = ?') && !sql.includes('WHERE pd.id = ? FOR UPDATE')) {
      const enrichDisp = (d) => {
        const pr = targetState.prescriptions.find((x) => x.id === d.prescription_id) || {};
        const v = targetState.visits.find((x) => x.id === d.visit_id) || {};
        const p = targetState.patients.find((x) => x.id === v.patient_id) || {};
        const dr = targetState.drugs.find((x) => x.id === d.drug_id) || {};
        const uDisp = targetState.users.find((u) => u.id === d.dispensed_by);
        const uRev = d.reversed_by ? targetState.users.find((u) => u.id === d.reversed_by) : null;
        return {
          ...d,
          visit_no: v.visit_no || null,
          patient_id: p.id || null,
          patient_no: p.patient_no || null,
          patient_name: p.full_name || null,
          drug_code: dr.code || null,
          drug_name: dr.name || null,
          drug_unit: dr.unit || null,
          prescribed_quantity: pr.quantity || null,
          dose: pr.dose || null,
          frequency: pr.frequency || null,
          dispensed_by_name: uDisp ? uDisp.full_name : null,
          reversed_by_name: uRev ? uRev.full_name : null,
        };
      };

      if (sql.includes('WHERE pd.prescription_id = ?')) {
        const rxId = Number(params[0]);
        return [targetState.prescription_dispensations.filter((d) => d.prescription_id === rxId).sort((a, b) => b.id - a.id).map(enrichDisp)];
      }
      if (sql.includes('LIMIT 8')) {
        return [targetState.prescription_dispensations.slice().sort((a, b) => b.id - a.id).slice(0, 8).map(enrichDisp)];
      }

      let list = [...targetState.prescription_dispensations];
      let idx = 0;
      if (sql.includes('p.full_name LIKE ?')) {
        const pat = params[idx];
        idx += 6;
        list = list.filter((d) => {
          const v = targetState.visits.find((x) => x.id === d.visit_id);
          const p = v ? targetState.patients.find((x) => x.id === v.patient_id) : null;
          const dr = targetState.drugs.find((x) => x.id === d.drug_id);
          const disp = targetState.users.find((u) => u.id === d.dispensed_by);
          return (
            likeMatches(p?.full_name || '', pat) ||
            likeMatches(p?.patient_no || '', pat) ||
            likeMatches(v?.visit_no || '', pat) ||
            likeMatches(dr?.name || '', pat) ||
            likeMatches(d.batch_number || '', pat) ||
            likeMatches(disp?.full_name || '', pat)
          );
        });
      }
      if (sql.includes('pd.status = ?')) {
        const st = params[idx++];
        list = list.filter((d) => d.status === st);
      }
      if (sql.includes('pd.dispense_type = ?')) {
        const dt = params[idx++];
        list = list.filter((d) => d.dispense_type === dt);
      }
      const limit = Number(params[idx++]);
      const offset = Number(params[idx++]);
      return [list.slice().sort((a, b) => b.id - a.id).slice(offset, offset + limit).map(enrichDisp)];
    }

    if (sql.includes('FROM drugs') && (sql.includes('WHERE id = ? FOR UPDATE') || sql.includes('ORDER BY'))) {
      if (sql.includes('WHERE id = ? FOR UPDATE')) {
        return [targetState.drugs.filter((d) => d.id === Number(params[0]))];
      }
      let list = [...targetState.drugs];
      if (sql.includes('LIKE ?')) {
        const pat = params[0];
        list = list.filter((d) => likeMatches(d.name, pat) || likeMatches(d.code || '', pat));
      }
      return [list];
    }

    if (sql.startsWith('INSERT INTO prescription_dispensations (')) {
      const rxId = Number(params[0]);
      const reqId = params[8];
      if (
        reqId &&
        targetState.prescription_dispensations.some(
          (d) => d.prescription_id === rxId && d.client_request_id === reqId
        )
      ) {
        const dup = new Error('Duplicate entry');
        dup.code = 'ER_DUP_ENTRY';
        throw dup;
      }
      const id = targetState.nextIds.prescription_dispensations++;
      targetState.prescription_dispensations.push({
        id,
        prescription_id: rxId,
        visit_id: Number(params[1]),
        drug_id: Number(params[2]),
        dispensed_by: Number(params[3]),
        quantity_dispensed: Number(params[4]),
        dispense_type: params[5],
        status: 'recorded',
        batch_number: params[6],
        notes: params[7],
        client_request_id: params[8],
        dispensed_at: new Date().toISOString(),
        reversed_by: null,
        reversed_at: null,
        reversal_reason: null,
        facility_id: null,
      });
      return [{ insertId: id }];
    }

    if (sql.startsWith('UPDATE drugs SET stock_qty = stock_qty - ? WHERE id = ?')) {
      const dr = targetState.drugs.find((d) => d.id === Number(params[1]));
      if (dr) dr.stock_qty = Number(dr.stock_qty) - Number(params[0]);
      return [{ affectedRows: dr ? 1 : 0 }];
    }

    if (sql.startsWith('UPDATE drugs SET stock_qty = stock_qty + ? WHERE id = ?')) {
      const dr = targetState.drugs.find((d) => d.id === Number(params[1]));
      if (dr) dr.stock_qty = Number(dr.stock_qty) + Number(params[0]);
      return [{ affectedRows: dr ? 1 : 0 }];
    }

    if (sql.startsWith('UPDATE prescriptions SET dispensed_quantity = ?, status = ?, dispensed_by = ?')) {
      const pr = targetState.prescriptions.find((x) => x.id === Number(params[3]));
      if (pr) {
        pr.dispensed_quantity = Number(params[0]);
        pr.status = params[1];
        pr.dispensed_by = Number(params[2]);
        pr.dispensed_at = new Date().toISOString();
      }
      return [{ affectedRows: pr ? 1 : 0 }];
    }

    if (sql.startsWith("UPDATE prescription_dispensations SET status = 'reversed'")) {
      const d = targetState.prescription_dispensations.find((x) => x.id === Number(params[2]));
      if (d) {
        d.status = 'reversed';
        d.reversed_by = Number(params[0]);
        d.reversed_at = new Date().toISOString();
        d.reversal_reason = params[1];
      }
      return [{ affectedRows: d ? 1 : 0 }];
    }

    if (sql.startsWith('UPDATE prescriptions SET dispensed_quantity = 0')) {
      const pr = targetState.prescriptions.find((x) => x.id === Number(params[0]));
      if (pr) {
        pr.dispensed_quantity = 0;
        pr.status = 'prescribed';
        pr.dispensed_by = null;
        pr.dispensed_at = null;
      }
      return [{ affectedRows: pr ? 1 : 0 }];
    }

    if (sql.startsWith('UPDATE prescriptions SET dispensed_quantity = ?, status = ? WHERE id = ?')) {
      const pr = targetState.prescriptions.find((x) => x.id === Number(params[2]));
      if (pr) {
        pr.dispensed_quantity = Number(params[0]);
        pr.status = params[1];
      }
      return [{ affectedRows: pr ? 1 : 0 }];
    }

    // 18. Laboratory & Imaging Management queries
    if (sql.includes('AS pending_orders') && sql.includes('FROM service_orders so')) {
      const mod = sql.includes("s.service_type = 'lab'") ? 'lab' : 'imaging';
      const list = targetState.service_orders.filter((so) => {
        const s = targetState.services.find((x) => x.id === so.service_id);
        return s && s.service_type === mod && so.status !== 'cancelled';
      });
      return [[{
        pending_orders: list.filter((o) => o.workflow_stage === 'pending').length,
        specimen_collected: list.filter((o) => o.workflow_stage === 'specimen_collected').length,
        specimen_rejected: list.filter((o) => o.workflow_stage === 'specimen_rejected').length,
        scheduled: list.filter((o) => o.workflow_stage === 'scheduled').length,
        draft_results: list.filter((o) => o.workflow_stage === 'draft_result').length,
        draft_reports: list.filter((o) => o.workflow_stage === 'draft_result').length,
        verified_pending_release: list.filter((o) => o.workflow_stage === 'verified').length,
        released_total: list.filter((o) => o.workflow_stage === 'released').length,
        urgent_open: list.filter((o) => ['urgent', 'stat'].includes(o.priority) && !['released', 'cancelled', 'not_performed'].includes(o.workflow_stage)).length,
      }]];
    }

    if (sql.includes('SELECT COUNT(*) AS total FROM service_orders so')) {
      const mod = params[0];
      let list = targetState.service_orders.filter((so) => {
        const s = targetState.services.find((x) => x.id === so.service_id);
        return s && s.service_type === mod && so.status !== 'cancelled';
      });
      let idx = 1;
      if (sql.includes('p.full_name LIKE ?')) {
        const pat = params[idx];
        idx += 7;
        list = list.filter((so) => {
          const v = targetState.visits.find((x) => x.id === so.visit_id);
          const p = v ? targetState.patients.find((x) => x.id === v.patient_id) : null;
          const s = targetState.services.find((x) => x.id === so.service_id);
          const ord = targetState.users.find((u) => u.id === so.ordered_by);
          const sp = targetState.lab_specimens.filter((l) => l.service_order_id === so.id).slice(-1)[0];
          return (
            likeMatches(p?.full_name || '', pat) ||
            likeMatches(p?.patient_no || '', pat) ||
            likeMatches(v?.visit_no || '', pat) ||
            likeMatches(s?.name || '', pat) ||
            likeMatches(s?.rhic_code || '', pat) ||
            likeMatches(ord?.full_name || '', pat) ||
            likeMatches(sp?.accession_no || '', pat)
          );
        });
      }
      if (sql.includes("so.workflow_stage NOT IN ('released', 'cancelled', 'not_performed')")) {
        list = list.filter((o) => !['released', 'cancelled', 'not_performed'].includes(o.workflow_stage));
      } else if (sql.includes('so.workflow_stage = ?')) {
        const st = params[idx++];
        list = list.filter((o) => o.workflow_stage === st);
      }
      if (sql.includes('so.priority = ?')) {
        const pr = params[idx++];
        list = list.filter((o) => o.priority === pr);
      }
      return [[{ total: list.length }]];
    }

    if (sql.includes('FROM service_orders so INNER JOIN services s') && (sql.includes('LIMIT ? OFFSET ?') || sql.includes('WHERE so.id = ? LIMIT 1'))) {
      const enrichOrder = (so) => {
        const v = targetState.visits.find((x) => x.id === so.visit_id) || {};
        const p = targetState.patients.find((x) => x.id === v.patient_id) || {};
        const vq = targetState.visit_queues.find((q) => q.visit_id === v.id);
        const dept = vq ? targetState.departments.find((d) => d.id === vq.department_id) : null;
        const s = targetState.services.find((x) => x.id === so.service_id) || {};
        const ord = targetState.users.find((u) => u.id === so.ordered_by);
        const can = so.cancelled_by ? targetState.users.find((u) => u.id === so.cancelled_by) : null;
        const sp = targetState.lab_specimens.filter((l) => l.service_order_id === so.id).sort((a, b) => b.id - a.id)[0] || null;
        const dr = targetState.diagnostic_reports.find((r) => r.service_order_id === so.id) || null;
        return {
          ...so,
          priority: so.priority || 'routine',
          workflow_stage: so.workflow_stage || 'pending',
          visit_no: v.visit_no || null,
          visit_type: v.visit_type || null,
          visit_status: v.status || null,
          department_name: dept ? dept.name : null,
          patient_id: p.id || null,
          patient_no: p.patient_no || null,
          patient_name: p.full_name || null,
          patient_sex: p.sex || null,
          patient_dob: p.date_of_birth || null,
          patient_phone: p.phone || null,
          patient_allergies: p.allergies || null,
          rhic_code: s.rhic_code || null,
          speciality: s.speciality || null,
          service_name: s.name || null,
          service_type: s.service_type || 'lab',
          ordered_by_name: ord ? ord.full_name : null,
          cancelled_by_name: can ? can.full_name : null,
          specimen_id: sp ? sp.id : null,
          accession_no: sp ? sp.accession_no : null,
          specimen_type: sp ? sp.specimen_type : null,
          collection_status: sp ? sp.collection_status : null,
          specimen_rejection_reason: sp ? sp.rejection_reason : null,
          collected_at: sp ? sp.collected_at : null,
          report_id: dr ? dr.id : null,
          result_status: dr ? dr.result_status : null,
          abnormal_flag: dr ? dr.abnormal_flag : null,
          numeric_value: dr ? dr.numeric_value : null,
          unit: dr ? dr.unit : null,
          reference_range: dr ? dr.reference_range : null,
          scheduled_for: dr ? dr.scheduled_for : null,
          released_at: dr ? dr.released_at : null,
        };
      };

      if (sql.includes('WHERE so.id = ? LIMIT 1')) {
        return [targetState.service_orders.filter((so) => so.id === Number(params[0])).map(enrichOrder)];
      }

      const mod = params[0];
      let list = targetState.service_orders.filter((so) => {
        const s = targetState.services.find((x) => x.id === so.service_id);
        return s && s.service_type === mod && so.status !== 'cancelled';
      });
      let idx = 1;
      if (sql.includes('p.full_name LIKE ?')) {
        const pat = params[idx];
        idx += 7;
        list = list.filter((so) => {
          const v = targetState.visits.find((x) => x.id === so.visit_id);
          const p = v ? targetState.patients.find((x) => x.id === v.patient_id) : null;
          const s = targetState.services.find((x) => x.id === so.service_id);
          const ord = targetState.users.find((u) => u.id === so.ordered_by);
          const sp = targetState.lab_specimens.filter((l) => l.service_order_id === so.id).slice(-1)[0];
          return (
            likeMatches(p?.full_name || '', pat) ||
            likeMatches(p?.patient_no || '', pat) ||
            likeMatches(v?.visit_no || '', pat) ||
            likeMatches(s?.name || '', pat) ||
            likeMatches(s?.rhic_code || '', pat) ||
            likeMatches(ord?.full_name || '', pat) ||
            likeMatches(sp?.accession_no || '', pat)
          );
        });
      }
      if (sql.includes("so.workflow_stage NOT IN ('released', 'cancelled', 'not_performed')")) {
        list = list.filter((o) => !['released', 'cancelled', 'not_performed'].includes(o.workflow_stage));
      } else if (sql.includes('so.workflow_stage = ?')) {
        const st = params[idx++];
        list = list.filter((o) => o.workflow_stage === st);
      }
      if (sql.includes('so.priority = ?')) {
        const pr = params[idx++];
        list = list.filter((o) => o.priority === pr);
      }
      const limit = Number(params[idx++]);
      const offset = Number(params[idx++]);
      return [list.slice().sort((a, b) => b.id - a.id).slice(offset, offset + limit).map(enrichOrder)];
    }

    if (sql.includes('FROM service_orders so INNER JOIN services s') && sql.includes('FOR UPDATE') && !sql.includes('AS resolved_price') && !sql.includes('AS price_level1')) {
      const rows = targetState.service_orders
        .filter((so) => so.id === Number(params[0]))
        .map((so) => {
          const s = targetState.services.find((x) => x.id === so.service_id) || {};
          const v = targetState.visits.find((x) => x.id === so.visit_id) || {};
          return {
            ...so,
            service_type: s.service_type || 'lab',
            service_name: s.name || null,
            visit_status: v.status || 'in_progress',
          };
        });
      return [rows];
    }

    if (sql.includes('FROM lab_specimens ls') && sql.includes('WHERE ls.service_order_id = ?')) {
      const oid = Number(params[0]);
      return [
        targetState.lab_specimens
          .filter((ls) => ls.service_order_id === oid)
          .sort((a, b) => b.id - a.id)
          .map((ls) => {
            const uCol = targetState.users.find((u) => u.id === ls.collected_by);
            const uRej = ls.rejected_by ? targetState.users.find((u) => u.id === ls.rejected_by) : null;
            return {
              ...ls,
              collected_by_name: uCol ? uCol.full_name : null,
              rejected_by_name: uRej ? uRej.full_name : null,
            };
          }),
      ];
    }

    if (sql.includes('FROM lab_specimens WHERE service_order_id = ?')) {
      const oid = Number(params[0]);
      return [targetState.lab_specimens.filter((ls) => ls.service_order_id === oid && ls.collection_status === 'collected').sort((a, b) => b.id - a.id).slice(0, 1)];
    }

    if (sql.includes('SELECT * FROM lab_specimens WHERE id = ? FOR UPDATE')) {
      return [targetState.lab_specimens.filter((ls) => ls.id === Number(params[0]))];
    }

    if (sql.startsWith('INSERT INTO lab_specimens (')) {
      const id = targetState.nextIds.lab_specimens++;
      targetState.lab_specimens.push({
        id,
        service_order_id: Number(params[0]),
        accession_no: params[1],
        specimen_type: params[2],
        collection_status: 'collected',
        collected_by: Number(params[3]),
        collected_at: params[4] instanceof Date ? params[4].toISOString() : params[4],
        container_code: params[5],
        rejection_reason: null,
        rejected_by: null,
        rejected_at: null,
        notes: params[6],
        created_at: new Date().toISOString(),
      });
      return [{ insertId: id }];
    }

    if (sql.startsWith("UPDATE lab_specimens SET collection_status = 'rejected'")) {
      const sp = targetState.lab_specimens.find((ls) => ls.id === Number(params[3]));
      if (sp) {
        sp.collection_status = 'rejected';
        sp.rejection_reason = params[0];
        sp.rejected_by = Number(params[1]);
        sp.rejected_at = new Date().toISOString();
        if (params[2]) sp.notes = params[2];
      }
      return [{ affectedRows: sp ? 1 : 0 }];
    }

    if (sql.includes('FROM diagnostic_reports dr') && sql.includes('WHERE dr.service_order_id = ?')) {
      const oid = Number(params[0]);
      return [
        targetState.diagnostic_reports
          .filter((dr) => dr.service_order_id === oid)
          .map((dr) => {
            const uEnt = targetState.users.find((u) => u.id === dr.entered_by);
            const uVer = dr.verified_by ? targetState.users.find((u) => u.id === dr.verified_by) : null;
            const uRel = dr.released_by ? targetState.users.find((u) => u.id === dr.released_by) : null;
            return {
              ...dr,
              entered_by_name: uEnt ? uEnt.full_name : null,
              verified_by_name: uVer ? uVer.full_name : null,
              released_by_name: uRel ? uRel.full_name : null,
            };
          }),
      ];
    }

    if (sql.includes('FROM diagnostic_reports WHERE service_order_id = ? FOR UPDATE')) {
      return [targetState.diagnostic_reports.filter((dr) => dr.service_order_id === Number(params[0]))];
    }

    if (sql.startsWith('INSERT INTO diagnostic_reports (')) {
      const id = targetState.nextIds.diagnostic_reports++;
      if (sql.includes("VALUES (?, 'lab'")) {
        targetState.diagnostic_reports.push({
          id,
          service_order_id: Number(params[0]),
          modality: 'lab',
          specimen_id: Number(params[1]),
          result_status: 'draft',
          numeric_value: params[2],
          unit: params[3],
          reference_range: params[4],
          abnormal_flag: params[5],
          result_text: params[6],
          impression: null,
          scheduled_for: null,
          result_notes: params[7],
          entered_by: Number(params[8]),
          entered_at: new Date().toISOString(),
          verified_by: null,
          verified_at: null,
          verification_notes: null,
          released_by: null,
          released_at: null,
        });
      } else if (sql.includes("'Imaging exam scheduled")) {
        targetState.diagnostic_reports.push({
          id,
          service_order_id: Number(params[0]),
          modality: 'imaging',
          specimen_id: null,
          result_status: 'draft',
          numeric_value: null,
          unit: null,
          reference_range: null,
          abnormal_flag: 'normal',
          result_text: 'Imaging exam scheduled — findings pending',
          impression: null,
          scheduled_for: params[1],
          result_notes: params[2],
          entered_by: Number(params[3]),
          entered_at: new Date().toISOString(),
          verified_by: null,
          verified_at: null,
          verification_notes: null,
          released_by: null,
          released_at: null,
        });
      } else if (sql.includes("'Imaging examination in progress")) {
        targetState.diagnostic_reports.push({
          id,
          service_order_id: Number(params[0]),
          modality: 'imaging',
          specimen_id: null,
          result_status: 'draft',
          numeric_value: null,
          unit: null,
          reference_range: null,
          abnormal_flag: 'normal',
          result_text: 'Imaging examination in progress — findings pending',
          impression: null,
          scheduled_for: null,
          result_notes: params[1],
          entered_by: Number(params[2]),
          entered_at: new Date().toISOString(),
          verified_by: null,
          verified_at: null,
          verification_notes: null,
          released_by: null,
          released_at: null,
        });
      } else if (sql.includes("'Imaging examination completed")) {
        targetState.diagnostic_reports.push({
          id,
          service_order_id: Number(params[0]),
          modality: 'imaging',
          specimen_id: null,
          result_status: 'draft',
          numeric_value: null,
          unit: null,
          reference_range: null,
          abnormal_flag: 'normal',
          result_text: 'Imaging examination completed — findings pending',
          impression: null,
          scheduled_for: null,
          result_notes: params[1],
          entered_by: Number(params[2]),
          entered_at: new Date().toISOString(),
          verified_by: null,
          verified_at: null,
          verification_notes: null,
          released_by: null,
          released_at: null,
        });
      } else {
        targetState.diagnostic_reports.push({
          id,
          service_order_id: Number(params[0]),
          modality: 'imaging',
          specimen_id: null,
          result_status: 'draft',
          numeric_value: null,
          unit: null,
          reference_range: null,
          abnormal_flag: params[1],
          result_text: params[2],
          impression: params[3],
          scheduled_for: params[4],
          result_notes: params[5],
          entered_by: Number(params[6]),
          entered_at: new Date().toISOString(),
          verified_by: null,
          verified_at: null,
          verification_notes: null,
          released_by: null,
          released_at: null,
        });
      }
      return [{ insertId: id }];
    }

    if (sql.startsWith('UPDATE diagnostic_reports SET specimen_id = ?')) {
      const dr = targetState.diagnostic_reports.find((r) => r.id === Number(params[8]));
      if (dr) {
        dr.specimen_id = Number(params[0]);
        dr.numeric_value = params[1];
        dr.unit = params[2];
        dr.reference_range = params[3];
        dr.abnormal_flag = params[4];
        dr.result_text = params[5];
        dr.result_notes = params[6];
        dr.entered_by = Number(params[7]);
        dr.entered_at = new Date().toISOString();
      }
      return [{ affectedRows: dr ? 1 : 0 }];
    }

    if (sql.startsWith('UPDATE diagnostic_reports SET scheduled_for = ?')) {
      const dr = targetState.diagnostic_reports.find((r) => r.id === Number(params[2]));
      if (dr) {
        dr.scheduled_for = params[0];
        if (params[1]) dr.result_notes = params[1];
      }
      return [{ affectedRows: dr ? 1 : 0 }];
    }

    if (sql.startsWith('UPDATE diagnostic_reports SET result_notes = COALESCE(?, result_notes) WHERE id = ?')) {
      const dr = targetState.diagnostic_reports.find((r) => r.id === Number(params[1]));
      if (dr && params[0]) dr.result_notes = params[0];
      return [{ affectedRows: dr ? 1 : 0 }];
    }

    if (sql.startsWith('UPDATE diagnostic_reports SET abnormal_flag = ?')) {
      const dr = targetState.diagnostic_reports.find((r) => r.id === Number(params[6]));
      if (dr) {
        dr.abnormal_flag = params[0];
        dr.result_text = params[1];
        dr.impression = params[2];
        if (params[3]) dr.scheduled_for = params[3];
        dr.result_notes = params[4];
        dr.entered_by = Number(params[5]);
        dr.entered_at = new Date().toISOString();
      }
      return [{ affectedRows: dr ? 1 : 0 }];
    }

    if (sql.startsWith("UPDATE diagnostic_reports SET result_status = 'verified'")) {
      const dr = targetState.diagnostic_reports.find((r) => r.id === Number(params[2]));
      if (dr) {
        dr.result_status = 'verified';
        dr.verified_by = Number(params[0]);
        dr.verified_at = new Date().toISOString();
        dr.verification_notes = params[1];
      }
      return [{ affectedRows: dr ? 1 : 0 }];
    }

    if (sql.startsWith("UPDATE diagnostic_reports SET result_status = 'released', verified_by =")) {
      const dr = targetState.diagnostic_reports.find((r) => r.id === Number(params[3]));
      if (dr) {
        dr.result_status = 'released';
        if (!dr.verified_by) dr.verified_by = Number(params[0]);
        if (!dr.verified_at) dr.verified_at = new Date().toISOString();
        if (params[1]) dr.verification_notes = params[1];
        dr.released_by = Number(params[2]);
        dr.released_at = new Date().toISOString();
      }
      return [{ affectedRows: dr ? 1 : 0 }];
    }

    if (sql.startsWith("UPDATE diagnostic_reports SET result_status = 'released'")) {
      const dr = targetState.diagnostic_reports.find((r) => r.id === Number(params[1]));
      if (dr) {
        dr.result_status = 'released';
        dr.released_by = Number(params[0]);
        dr.released_at = new Date().toISOString();
      }
      return [{ affectedRows: dr ? 1 : 0 }];
    }

    if (sql.startsWith('UPDATE service_orders SET priority = ? WHERE id = ?')) {
      const so = targetState.service_orders.find((x) => x.id === Number(params[1]));
      if (so) so.priority = params[0];
      return [{ affectedRows: so ? 1 : 0 }];
    }

    if (sql.startsWith("UPDATE service_orders SET workflow_stage = '")) {
      const m = sql.match(/SET workflow_stage = '([^']+)'/);
      const so = targetState.service_orders.find((x) => x.id === Number(params[0]));
      if (so && m) so.workflow_stage = m[1];
      return [{ affectedRows: so ? 1 : 0 }];
    }

    if (sql.startsWith('UPDATE service_orders SET workflow_stage = ? WHERE id = ?')) {
      const so = targetState.service_orders.find((x) => x.id === Number(params[1]));
      if (so) so.workflow_stage = params[0];
      return [{ affectedRows: so ? 1 : 0 }];
    }

    if (sql.startsWith("UPDATE service_orders SET status = 'done'")) {
      const so = targetState.service_orders.find((x) => x.id === Number(params[2]));
      if (so) {
        so.status = 'done';
        so.workflow_stage = 'released';
        so.result_text = params[0];
        so.result_by = Number(params[1]);
        so.result_at = new Date().toISOString();
      }
      return [{ affectedRows: so ? 1 : 0 }];
    }

    // 17. Milestone 6E — Appointments CRUD, slot conflict & check-in handlers
    if (sql.startsWith('SELECT COUNT(*) AS total FROM appointments a')) {
      let list = [...targetState.appointments];
      let idx = 0;
      if (sql.includes("COALESCE(a.appointment_no, '') LIKE ?")) {
        const pat = params[idx];
        idx += 4;
        list = list.filter((a) => {
          const p = targetState.patients.find((x) => x.id === a.patient_id);
          return (
            likeMatches(a.appointment_no || '', pat) ||
            likeMatches(p?.patient_no || '', pat) ||
            likeMatches(p?.full_name || '', pat) ||
            likeMatches(p?.phone || '', pat)
          );
        });
      }
      if (sql.includes('a.status = ?')) {
        const st = params[idx++];
        list = list.filter((a) => a.status === st);
      }
      if (sql.includes('a.department_id = ?')) {
        const did = Number(params[idx++]);
        list = list.filter((a) => a.department_id === did);
      }
      if (sql.includes('a.doctor_id = ?')) {
        const docId = Number(params[idx++]);
        list = list.filter((a) => a.doctor_id === docId);
      }
      if (sql.includes('a.patient_id = ?')) {
        const pid = Number(params[idx++]);
        list = list.filter((a) => a.patient_id === pid);
      }
      if (sql.includes('a.appointment_date >= ?')) {
        const df = params[idx++];
        list = list.filter((a) => String(a.appointment_date).slice(0, 10) >= df);
      }
      if (sql.includes('a.appointment_date <= ?')) {
        const dt = params[idx++];
        list = list.filter((a) => String(a.appointment_date).slice(0, 10) <= dt);
      }
      return [[{ total: list.length }]];
    }

    if (sql.includes('FROM appointments a LEFT JOIN patients p') && sql.includes('LIMIT ? OFFSET ?')) {
      let list = [...targetState.appointments];
      let idx = 0;
      if (sql.includes("COALESCE(a.appointment_no, '') LIKE ?")) {
        const pat = params[idx];
        idx += 4;
        list = list.filter((a) => {
          const p = targetState.patients.find((x) => x.id === a.patient_id);
          return (
            likeMatches(a.appointment_no || '', pat) ||
            likeMatches(p?.patient_no || '', pat) ||
            likeMatches(p?.full_name || '', pat) ||
            likeMatches(p?.phone || '', pat)
          );
        });
      }
      if (sql.includes('a.status = ?')) {
        const st = params[idx++];
        list = list.filter((a) => a.status === st);
      }
      if (sql.includes('a.department_id = ?')) {
        const did = Number(params[idx++]);
        list = list.filter((a) => a.department_id === did);
      }
      if (sql.includes('a.doctor_id = ?')) {
        const docId = Number(params[idx++]);
        list = list.filter((a) => a.doctor_id === docId);
      }
      if (sql.includes('a.patient_id = ?')) {
        const pid = Number(params[idx++]);
        list = list.filter((a) => a.patient_id === pid);
      }
      if (sql.includes('a.appointment_date >= ?')) {
        const df = params[idx++];
        list = list.filter((a) => String(a.appointment_date).slice(0, 10) >= df);
      }
      if (sql.includes('a.appointment_date <= ?')) {
        const dt = params[idx++];
        list = list.filter((a) => String(a.appointment_date).slice(0, 10) <= dt);
      }
      const limit = Number(params[idx++]);
      const offset = Number(params[idx++]);
      return [
        list
          .slice()
          .sort((a, b) => String(a.appointment_date).localeCompare(String(b.appointment_date)) || b.id - a.id)
          .slice(offset, offset + limit)
          .map((a) => {
            const p = targetState.patients.find((x) => x.id === a.patient_id) || {};
            const d = targetState.departments.find((x) => x.id === a.department_id) || {};
            const doc = targetState.users.find((u) => u.id === a.doctor_id) || {};
            const srv = targetState.services.find((s) => s.id === a.service_id) || {};
            const vq = targetState.visit_queues.find((q) => q.appointment_id === a.id);
            const v = vq ? targetState.visits.find((vx) => vx.id === vq.visit_id) : null;
            const cre = targetState.users.find((u) => u.id === a.created_by) || {};
            return {
              ...a,
              patient_no: p.patient_no || null,
              patient_name: p.full_name || null,
              patient_phone: p.phone || null,
              patient_sex: p.sex || null,
              patient_dob: p.date_of_birth || null,
              department_name: d.name || null,
              doctor_name: doc.full_name || null,
              service_name: srv.name || null,
              service_type: srv.service_type || null,
              linked_visit_id: vq ? vq.visit_id : null,
              linked_visit_no: v ? v.visit_no : null,
              linked_queue_status: vq ? vq.queue_status : null,
              created_by_name: cre.full_name || null,
            };
          }),
      ];
    }

    if (sql.includes('SELECT status, COUNT(*) AS cnt FROM appointments GROUP BY status')) {
      const counts = {};
      for (const a of targetState.appointments) {
        counts[a.status] = (counts[a.status] || 0) + 1;
      }
      return [Object.entries(counts).map(([status, cnt]) => ({ status, cnt }))];
    }

    if (sql.includes('FROM appointments a LEFT JOIN patients p') && sql.includes('WHERE a.id = ?')) {
      const aid = Number(params[0]);
      const a = targetState.appointments.find((x) => x.id === aid);
      if (!a) return [[]];
      const p = targetState.patients.find((x) => x.id === a.patient_id) || {};
      const d = targetState.departments.find((x) => x.id === a.department_id) || {};
      const doc = targetState.users.find((u) => u.id === a.doctor_id) || {};
      const srv = targetState.services.find((s) => s.id === a.service_id) || {};
      const vq = targetState.visit_queues.find((q) => q.appointment_id === a.id);
      const v = vq ? targetState.visits.find((vx) => vx.id === vq.visit_id) : null;
      const cre = targetState.users.find((u) => u.id === a.created_by) || {};
      return [[{
        ...a,
        patient_no: p.patient_no || null,
        patient_name: p.full_name || null,
        patient_phone: p.phone || null,
        patient_sex: p.sex || null,
        patient_dob: p.date_of_birth || null,
        department_name: d.name || null,
        doctor_name: doc.full_name || null,
        service_name: srv.name || null,
        service_type: srv.service_type || null,
        linked_visit_id: vq ? vq.visit_id : null,
        linked_visit_no: v ? v.visit_no : null,
        linked_queue_status: vq ? vq.queue_status : null,
        created_by_name: cre.full_name || null,
      }]];
    }

    if (sql.includes("FROM audit_logs al LEFT JOIN users u ON u.id = al.user_id WHERE al.table_name = 'appointments' AND al.record_id = ?")) {
      const rid = Number(params[0]);
      return [
        targetState.audit_logs
          .filter((al) => al.table_name === 'appointments' && Number(al.record_id) === rid)
          .slice()
          .sort((a, b) => b.id - a.id)
          .map((al) => {
            const u = targetState.users.find((x) => x.id === al.user_id);
            return { ...al, actor_name: u ? u.full_name : 'System' };
          }),
      ];
    }

    if (sql.includes('FROM appointments WHERE patient_id = ? AND appointment_date = ?')) {
      const pid = Number(params[0]);
      const dt = params[1];
      const ex = Number(params[2]);
      return [
        targetState.appointments.filter(
          (a) =>
            a.patient_id === pid &&
            String(a.appointment_date).slice(0, 10) === dt &&
            ['scheduled', 'confirmed', 'checked_in'].includes(a.status) &&
            a.id !== ex
        ),
      ];
    }

    if (sql.includes('FROM appointments WHERE doctor_id = ? AND appointment_date = ? AND appointment_time = ?')) {
      const docId = Number(params[0]);
      const dt = params[1];
      const tm = params[2];
      const ex = Number(params[3]);
      return [
        targetState.appointments.filter(
          (a) =>
            a.doctor_id === docId &&
            String(a.appointment_date).slice(0, 10) === dt &&
            (a.appointment_time ? `${String(a.appointment_time).slice(0, 5)}:00` : null) === tm &&
            ['scheduled', 'confirmed', 'checked_in'].includes(a.status) &&
            a.id !== ex
        ),
      ];
    }

    if (sql.includes('SELECT id, registered_facility_id FROM patients WHERE id = ?')) {
      return [targetState.patients.filter((p) => p.id === Number(params[0]))];
    }

    if (sql.includes('FROM users u INNER JOIN user_roles ur ON ur.user_id = u.id INNER JOIN roles r ON r.id = ur.role_id WHERE u.id = ?')) {
      const uid = Number(params[0]);
      const u = targetState.users.find((x) => x.id === uid);
      if (!u) return [[]];
      const docRoles = new Set(
        targetState.roles
          .filter((r) => ['doctor', 'clinical_director'].includes(String(r.name).toLowerCase()))
          .map((r) => r.id)
      );
      const hasRole = targetState.user_roles.some(
        (ur) => ur.user_id === uid && docRoles.has(ur.role_id) && Number(ur.is_active ?? 1) === 1
      );
      return [hasRole ? [{ id: u.id, is_active: u.is_active }] : []];
    }

    if (sql.startsWith('INSERT INTO appointments (')) {
      const id = targetState.nextIds.appointments++;
      targetState.appointments.push({
        id,
        appointment_no: params[0],
        patient_id: Number(params[1]),
        department_id: Number(params[2]),
        doctor_id: params[3] ?? null,
        service_id: params[4] ?? null,
        appointment_date: params[5],
        appointment_time: params[6] ?? null,
        status: params[7],
        reason: params[8] ?? null,
        notes: params[9] ?? null,
        cancellation_reason: null,
        facility_id: params[10] ?? null,
        created_by: Number(params[11]),
        updated_by: Number(params[12]),
        created_at: new Date().toISOString(),
        updated_at: null,
      });
      return [{ insertId: id }];
    }

    if (sql.includes('FROM appointments WHERE id = ? FOR UPDATE')) {
      return [targetState.appointments.filter((a) => a.id === Number(params[0]))];
    }

    if (sql.startsWith('UPDATE appointments SET department_id = ?')) {
      const aid = Number(params[9]);
      const a = targetState.appointments.find((x) => x.id === aid);
      if (a) {
        a.department_id = Number(params[0]);
        a.doctor_id = params[1] ?? null;
        a.service_id = params[2] ?? null;
        a.appointment_date = params[3];
        a.appointment_time = params[4] ?? null;
        a.status = params[5];
        a.reason = params[6] ?? null;
        a.notes = params[7] ?? null;
        a.updated_by = Number(params[8]);
        a.updated_at = new Date().toISOString();
      }
      return [{ affectedRows: a ? 1 : 0 }];
    }

    if (sql.startsWith("UPDATE appointments SET status = 'cancelled'")) {
      const a = targetState.appointments.find((x) => x.id === Number(params[2]));
      if (a) {
        a.status = 'cancelled';
        a.cancellation_reason = params[0];
        a.updated_by = Number(params[1]);
        a.updated_at = new Date().toISOString();
      }
      return [{ affectedRows: a ? 1 : 0 }];
    }

    // 18. Milestone 6H — Billing, Payments, Insurance & Financial Reconciliation handlers
    if (sql.includes('FROM invoices i') && sql.includes("WHERE i.visit_id = ? AND i.status <> 'cancelled'")) {
      const vid = Number(params[0]);
      return [
        targetState.invoices
          .filter((i) => i.visit_id === vid && i.status !== 'cancelled')
          .sort((a, b) => b.id - a.id)
          .map((i) => ({
            ...i,
            paid_total: targetState.payments
              .filter((p) => p.invoice_id === i.id && p.status !== 'reversed')
              .reduce((s, p) => s + Number(p.amount || 0), 0),
          })),
      ];
    }

    if (sql.includes('FROM tariff_groups ORDER BY id ASC')) {
      return [targetState.tariff_groups];
    }
    if (sql.includes('SELECT id, code FROM tariff_groups WHERE id = ?') || sql.includes('SELECT id FROM tariff_groups WHERE id = ?')) {
      return [targetState.tariff_groups.filter((t) => t.id === Number(params[0]))];
    }
    if (sql.includes('SELECT id, name FROM services WHERE id = ?')) {
      return [targetState.services.filter((s) => s.id === Number(params[0]))];
    }
    if (sql.includes('SELECT price_level1, price_level2, price_level3 FROM service_prices')) {
      return [targetState.service_prices.filter((sp) => sp.service_id === Number(params[0]) && sp.tariff_group_id === Number(params[1]))];
    }
    if (sql.includes('FROM services s LEFT JOIN service_prices sp1') && sql.includes("AND s.service_type = 'consultation'")) {
      const tgId = Number(params[0]);
      const sid = Number(params[1]);
      const vid = Number(params[2]);
      const s = targetState.services.find((x) => x.id === sid && x.service_type === 'consultation' && (x.is_active ?? 1) === 1);
      if (!s) return [[]];
      const alreadyBilled = targetState.invoice_items.some((ii) => {
        const inv = targetState.invoices.find((i) => i.id === ii.invoice_id);
        if (!inv || inv.visit_id !== vid || ['cancelled', 'refunded'].includes(inv.status)) return false;
        return ii.active_bill_key === `vcon:${vid}` || (ii.item_type === 'consultation' && (Number(ii.service_id) === s.id || Boolean(ii.consultation_id)));
      });
      if (alreadyBilled) return [[]];
      const sp1 = targetState.service_prices.find((sp) => sp.service_id === s.id && sp.tariff_group_id === tgId && (sp.is_active ?? 1) === 1);
      const sp2 = targetState.service_prices.find((sp) => sp.service_id === s.id && sp.tariff_group_id === 1 && (sp.is_active ?? 1) === 1);
      const sp = sp1 || sp2 || {};
      return [[{
        service_id: s.id,
        rhic_code: s.rhic_code,
        service_name: s.name,
        service_type: s.service_type,
        price_level1: Number(sp.price_level1 || 0),
        price_level2: Number(sp.price_level2 || 0),
        price_level3: Number(sp.price_level3 || 0),
      }]];
    }
    if (sql.includes('FROM services s LEFT JOIN service_prices sp') && !sql.includes('LEFT JOIN service_prices sp1')) {
      let srvList = [...targetState.services];
      if (sql.includes('s.name LIKE ?')) {
        const pat = params[0];
        srvList = srvList.filter((s) => likeMatches(s.name, pat) || likeMatches(s.rhic_code || '', pat));
      }
      const rows = [];
      for (const s of srvList) {
        const prices = targetState.service_prices.filter((sp) => sp.service_id === s.id);
        if (prices.length === 0) {
          rows.push({ ...s, tariff_group_id: null, tariff_code: null, price_level1: null, price_level2: null, price_level3: null });
        } else {
          for (const sp of prices) {
            const tg = targetState.tariff_groups.find((t) => t.id === sp.tariff_group_id) || {};
            rows.push({ ...s, ...sp, tariff_code: tg.code || null });
          }
        }
      }
      return [rows];
    }
    if (sql.startsWith('INSERT INTO service_prices')) {
      const sid = Number(params[0]);
      const tgid = Number(params[1]);
      const existing = targetState.service_prices.find((x) => x.service_id === sid && x.tariff_group_id === tgid);
      if (existing) {
        existing.price_level1 = Number(params[2]);
        existing.price_level2 = Number(params[3]);
        existing.price_level3 = Number(params[4]);
      } else {
        targetState.service_prices.push({
          service_id: sid,
          tariff_group_id: tgid,
          price_level1: Number(params[2]),
          price_level2: Number(params[3]),
          price_level3: Number(params[4]),
        });
      }
      return [{ affectedRows: 1 }];
    }

    if (
      sql.includes('FROM insurers ins LEFT JOIN tariff_groups tg') ||
      sql.includes('FROM insurers i LEFT JOIN tariff_groups tg')
    ) {
      const list =
        sql.includes('ins.is_active = 1') || sql.includes('i.is_active = 1')
          ? targetState.insurers.filter((i) => i.is_active === 1)
          : targetState.insurers;
      return [
        list.map((i) => {
          const tg = targetState.tariff_groups.find((t) => t.id === i.tariff_group_id) || {};
          return { ...i, tariff_group_code: tg.code || null, tariff_group_name: tg.name || null };
        }),
      ];
    }
    if (sql.includes('SELECT id FROM insurers WHERE LOWER(name) = LOWER(?)')) {
      const nm = String(params[0]).toLowerCase();
      const cd = params[1] ? String(params[1]).toLowerCase() : null;
      return [targetState.insurers.filter((i) => i.name.toLowerCase() === nm || (cd && (i.code || '').toLowerCase() === cd))];
    }
    if (sql.startsWith('INSERT INTO insurers (')) {
      const id = targetState.nextIds.insurers++;
      targetState.insurers.push({
        id,
        code: params[0],
        name: params[1],
        scheme_type: params[2] || 'private',
        tariff_group_id: Number(params[3]),
        copay_percent: Number(params[4]),
        requires_preauth_over_amount: params[5] !== null && params[5] !== undefined ? Number(params[5]) : null,
        contact_phone: params[6],
        contact_email: params[7],
        contract_ref: params[8] || null,
        contract_start: params[9] || null,
        contract_end: params[10] || null,
        authoritative_source: params[11] || null,
        is_active: 1,
        created_at: new Date().toISOString(),
      });
      return [{ insertId: id }];
    }
    if (
      sql.includes('SELECT id, name, is_active FROM insurers WHERE id = ?') ||
      sql.includes('SELECT id, name FROM insurers WHERE id = ?')
    ) {
      return [targetState.insurers.filter((i) => i.id === Number(params[0]))];
    }

    if (sql.includes('FROM patient_insurances pi INNER JOIN patients p')) {
      let list = [...targetState.patient_insurances];
      let idx = 0;
      if (sql.includes('pi.patient_id = ?')) {
        const pid = Number(params[idx++]);
        list = list.filter((x) => x.patient_id === pid);
      }
      if (sql.includes('p.full_name LIKE ?')) {
        const pat = params[idx];
        list = list.filter((pi) => {
          const p = targetState.patients.find((x) => x.id === pi.patient_id) || {};
          const ins = targetState.insurers.find((x) => x.id === pi.insurer_id) || {};
          return likeMatches(p.full_name, pat) || likeMatches(p.patient_no, pat) || likeMatches(pi.card_number || '', pat) || likeMatches(ins.name || '', pat);
        });
      }
      return [
        list.map((pi) => {
          const p = targetState.patients.find((x) => x.id === pi.patient_id) || {};
          const ins = targetState.insurers.find((x) => x.id === pi.insurer_id) || {};
          const pl = pi.plan_id ? targetState.insurance_plans.find((x) => x.id === pi.plan_id) : null;
          const gp = pi.guardian_patient_id ? targetState.patients.find((x) => x.id === pi.guardian_patient_id) : null;
          const ver = pi.verified_by ? targetState.users.find((u) => u.id === pi.verified_by) : null;
          return {
            ...pi,
            patient_no: p.patient_no,
            patient_name: p.full_name,
            insurer_name: ins.name,
            plan_name: pl ? pl.plan_name : null,
            plan_copay_percent: pl ? pl.default_copay_percent : null,
            guardian_patient_name: gp ? gp.full_name : null,
            guardian_patient_no: gp ? gp.patient_no : null,
            copay_percent: ins.copay_percent ?? 0,
            tariff_group_id: ins.tariff_group_id,
            verified_by_name: ver ? ver.full_name : null,
          };
        }),
      ];
    }
    if (sql.includes('FROM patient_insurances pi INNER JOIN insurers ins ON ins.id = pi.insurer_id WHERE pi.id = ?')) {
      const pi = targetState.patient_insurances.find((x) => x.id === Number(params[0]));
      if (!pi) return [[]];
      const ins = targetState.insurers.find((i) => i.id === pi.insurer_id) || {};
      return [[{ ...pi, copay_percent: ins.copay_percent ?? 0, tariff_group_id: ins.tariff_group_id, insurer_active: ins.is_active ?? 1 }]];
    }
    if (
      sql.includes('FROM patient_insurances WHERE patient_id = ? AND insurer_id = ? AND card_number = ?') &&
      sql.includes('id <> ?')
    ) {
      return [
        targetState.patient_insurances
          .filter(
            (policy) =>
              policy.patient_id === Number(params[0]) &&
              policy.insurer_id === Number(params[1]) &&
              policy.card_number === params[2] &&
              Number(policy.is_active) === 1 &&
              policy.id !== Number(params[3])
          )
          .map(({ id }) => ({ id })),
      ];
    }
    if (
      sql.includes('FROM patient_insurances WHERE patient_id = ? AND insurer_id = ? AND card_number = ?') &&
      sql.includes('ORDER BY id DESC')
    ) {
      const policy = targetState.patient_insurances
        .filter(
          (item) =>
            item.patient_id === Number(params[0]) &&
            item.insurer_id === Number(params[1]) &&
            item.card_number === params[2] &&
            Number(item.is_active) === 1
        )
        .sort((a, b) => b.id - a.id)[0];
      return [policy ? [policy] : []];
    }
    if (sql.includes('SELECT id, patient_id, insurer_id, card_number FROM patient_insurances WHERE id = ? FOR UPDATE')) {
      return [targetState.patient_insurances.filter((policy) => policy.id === Number(params[0]))];
    }
    if (
      sql.includes('SELECT id, patient_id, insurer_id, plan_id, scheme_name, card_number, policy_number') &&
      sql.includes('FROM patient_insurances WHERE id = ? FOR UPDATE')
    ) {
      return [targetState.patient_insurances.filter((policy) => policy.id === Number(params[0]))];
    }
    if (
      sql.includes('SELECT id, patient_id, insurer_id, plan_id, scheme_name, card_number, policy_number') &&
      sql.includes('FROM patient_insurances WHERE patient_id = ? AND insurer_id = ? AND policy_number = ?')
    ) {
      const policy = targetState.patient_insurances
        .filter(
          (item) =>
            item.patient_id === Number(params[0]) &&
            item.insurer_id === Number(params[1]) &&
            item.policy_number === params[2] &&
            Number(item.is_active) === 1
        )
        .sort((a, b) => b.id - a.id)[0];
      return [policy ? [policy] : []];
    }
    if (
      sql.includes('SELECT id FROM patient_insurances') &&
      sql.includes('policy_number = ? AND is_active = 1 AND id <> ?')
    ) {
      return [
        targetState.patient_insurances
          .filter(
            (policy) =>
              policy.patient_id === Number(params[0]) &&
              policy.insurer_id === Number(params[1]) &&
              policy.policy_number === params[2] &&
              Number(policy.is_active) === 1 &&
              policy.id !== Number(params[3])
          )
          .map(({ id }) => ({ id })),
      ];
    }
    if (sql.includes('SELECT * FROM patient_insurances WHERE id = ? FOR UPDATE')) {
      return [targetState.patient_insurances.filter((x) => x.id === Number(params[0]))];
    }
    if (sql.startsWith('INSERT INTO patient_insurances') && sql.includes('principal_member_number')) {
      const id = targetState.nextIds.patient_insurances++;
      targetState.patient_insurances.push({
        id,
        patient_id: Number(params[0]),
        insurer_id: Number(params[1]),
        plan_id: params[2] ? Number(params[2]) : null,
        scheme_name: params[3] || null,
        card_number: params[4],
        policy_number: params[5] || null,
        principal_name: params[6] || null,
        principal_member_number: params[7] || null,
        relationship_to_principal: params[8] || 'self',
        dependant_number: params[9] || null,
        valid_from: params[10] || null,
        valid_to: params[11] || null,
        eligibility_status: params[12] || 'pending',
        preauth_required: 0,
        preauth_status: 'not_required',
        verified_by: params[13] || null,
        verified_at: Number(params[14]) === 1 ? new Date().toISOString() : null,
        created_by: params[15],
        is_active: 1,
        added_at: new Date().toISOString(),
      });
      return [{ insertId: id }];
    }
    if (sql.startsWith('UPDATE patient_insurances SET insurer_id = ?')) {
      const policy = targetState.patient_insurances.find(
        (item) => item.id === Number(params[15])
      );
      if (policy) {
        Object.assign(policy, {
          insurer_id: Number(params[0]),
          plan_id: params[1] ? Number(params[1]) : null,
          scheme_name: params[2] || null,
          card_number: params[3],
          policy_number: params[4] || null,
          principal_name: params[5] || null,
          principal_member_number: params[6] || null,
          relationship_to_principal: params[7],
          dependant_number: params[8] || null,
          valid_from: params[9] || null,
          valid_to: params[10] || null,
          eligibility_status: params[11],
          verified_by: params[12] || null,
          verified_at:
            Number(params[13]) === 1 ? new Date().toISOString() : params[14] || null,
        });
      }
      return [{ affectedRows: policy ? 1 : 0 }];
    }
    if (sql.startsWith('INSERT INTO patient_insurances (')) {
      const id = targetState.nextIds.patient_insurances++;
      targetState.patient_insurances.push({
        id,
        patient_id: Number(params[0]),
        insurer_id: Number(params[1]),
        plan_id: params[2] ? Number(params[2]) : null,
        scheme_name: params[3] || null,
        plan_category: params[4] || null,
        card_number: params[5],
        policy_number: params[6] || null,
        principal_name: params[7],
        relationship_to_principal: params[8] || 'self',
        dependant_number: params[9] || null,
        guardian_patient_id: params[10] ? Number(params[10]) : null,
        amount_limit: params[11],
        valid_from: params[12],
        valid_to: params[13],
        eligibility_status: params[14],
        supporting_doc_ref: params[15] || null,
        preauth_required: Number(params[16] || 0),
        preauth_status: params[17] || 'not_required',
        preauth_reference: params[18] || null,
        notes: params[19],
        verified_by: params[20],
        verified_at: params[20] ? new Date().toISOString() : null,
        created_by: params[21],
        is_active: 1,
        added_at: new Date().toISOString(),
      });
      return [{ insertId: id }];
    }
    if (sql.startsWith('UPDATE patient_insurances SET eligibility_status = ?')) {
      const pi = targetState.patient_insurances.find((x) => x.id === Number(params[11]));
      if (pi) {
        pi.eligibility_status = params[0];
        pi.preauth_status = params[1];
        pi.preauth_reference = params[2];
        pi.amount_limit = params[3];
        pi.valid_from = params[4];
        pi.valid_to = params[5];
        pi.is_active = Number(params[6]);
        pi.notes = params[7];
        if (Number(params[8]) === 1) {
          pi.verified_by = Number(params[9]);
          pi.verified_at = new Date().toISOString();
        }
      }
      return [{ affectedRows: pi ? 1 : 0 }];
    }

    // Billable visits selector query
    if (sql.includes("WHERE v.status <> 'cancelled'") && sql.includes('FROM visits v') && sql.includes('ORDER BY v.id DESC')) {
      const visits = targetState.visits
        .filter((v) => v.status !== 'cancelled')
        .sort((a, b) => b.id - a.id)
        .map((v) => {
          const p = targetState.patients.find((x) => x.id === v.patient_id) || {};
          return {
            id: v.id,
            visit_no: v.visit_no,
            patient_id: v.patient_id,
            payer_type: v.payer_type,
            visit_type: v.visit_type,
            status: v.status,
            created_at: v.created_at,
            patient_no: p.patient_no,
            patient_name: p.full_name,
          };
        });
      return [visits];
    }

    // Chargeable events queries
    if (
      sql.includes('v.payer_type, v.patient_insurance_id, v.visit_type, v.status, p.patient_no') ||
      (sql.includes('COALESCE(v.payment_gate_enforced, 0) AS payment_gate_enforced') && sql.includes('p.patient_no') && sql.includes('FROM visits v INNER JOIN patients p'))
    ) {
      const v = targetState.visits.find((x) => x.id === Number(params[0]));
      if (!v) return [[]];
      const p = targetState.patients.find((x) => x.id === v.patient_id) || {};
      return [[{
        ...v,
        payment_gate_enforced: targetState.enforcePaymentGates ? (v.payment_gate_enforced ?? 1) : 0,
        tariff_level: v.tariff_level ?? 1,
        patient_no: p.patient_no,
        patient_name: p.full_name,
        patient_tariff_group_id: p.tariff_group_id || null,
        nationality_group: p.nationality_group || 'RWANDAN',
      }]];
    }
    if (sql.includes('pr.id AS prescription_id') && sql.includes('FROM prescriptions pr INNER JOIN drugs dr') && sql.includes('NOT EXISTS')) {
      const vid = Number(params[0]);
      const activeKeys = new Set(targetState.invoice_items.map((ii) => ii.active_bill_key).filter(Boolean));
      return [
        targetState.prescriptions
          .filter((pr) => pr.visit_id === vid && ['prescribed', 'partially_dispensed'].includes(pr.status) && !activeKeys.has(`rx:${pr.id}`))
          .map((pr) => {
            const dr = targetState.drugs.find((d) => d.id === pr.drug_id) || {};
            return {
              prescription_id: pr.id,
              drug_id: pr.drug_id,
              drug_code: dr.code,
              drug_name: dr.name,
              drug_unit: dr.unit,
              quantity: pr.quantity,
              dispensed_quantity: pr.dispensed_quantity || 0,
              unit_price: Number(pr.unit_price || dr.unit_price || 0),
              payment_gate_status: pr.payment_gate_status || 'awaiting_payment',
            };
          }),
      ];
    }
    if (sql.includes('FROM prescription_dispensations pd INNER JOIN prescriptions pr') && sql.includes('WHERE pr.visit_id = ?')) {
      const vid = Number(params[0]);
      const activeKeys = new Set(targetState.invoice_items.map((ii) => ii.active_bill_key).filter(Boolean));
      return [
        targetState.prescription_dispensations
          .filter((pd) => {
            const pr = targetState.prescriptions.find((x) => x.id === pd.prescription_id);
            return pr && pr.visit_id === vid && pd.status === 'recorded' && !activeKeys.has(`disp:${pd.id}`) && !activeKeys.has(`rx:${pd.prescription_id}`);
          })
          .map((pd) => {
            const pr = targetState.prescriptions.find((x) => x.id === pd.prescription_id);
            const dr = targetState.drugs.find((d) => d.id === pd.drug_id) || {};
            const u = targetState.users.find((x) => x.id === pd.dispensed_by);
            return {
              dispensation_id: pd.id,
              prescription_id: pr.id,
              drug_id: pd.drug_id,
              drug_code: dr.code,
              drug_name: dr.name,
              drug_unit: dr.unit,
              quantity_dispensed: pd.quantity_dispensed,
              unit_price: pr.unit_price,
              dispensed_at: pd.dispensed_at,
              dispensed_by_name: u ? u.full_name : null,
            };
          }),
      ];
    }
    if (
      sql.includes('AS resolved_unit_price FROM service_orders so') ||
      (sql.includes('so.id AS service_order_id') && sql.includes('AS price_level3 FROM service_orders so'))
    ) {
      const tgId = params[0] ? Number(params[0]) : null;
      const vid = Number(params[1]);
      const allowPrepay = sql.includes('AND 1 = 1 AND');
      const activeKeys = new Set(targetState.invoice_items.map((ii) => ii.active_bill_key).filter(Boolean));
      return [
        targetState.service_orders
          .filter(
            (so) =>
              so.visit_id === vid &&
              !['cancelled', 'not_performed'].includes(so.status) &&
              !['cancelled', 'not_performed'].includes(so.workflow_stage) &&
              (allowPrepay || so.status === 'done' || ['verified', 'released'].includes(so.workflow_stage)) &&
              !activeKeys.has(`so:${so.id}`)
          )
          .map((so) => {
            const s = targetState.services.find((x) => x.id === so.service_id) || {};
            const dr = targetState.diagnostic_reports.find((r) => r.service_order_id === so.id) || {};
            const ord = targetState.users.find((u) => u.id === so.ordered_by);
            const matchedSp = tgId ? targetState.service_prices.find((sp) => sp.service_id === s.id && sp.tariff_group_id === tgId) : null;
            const anySps = targetState.service_prices.filter((sp) => sp.service_id === s.id);
            const minSp = anySps.length > 0 ? Math.min(...anySps.map((x) => Number(x.price_level1))) : 0;
            const p1 = matchedSp ? Number(matchedSp.price_level1) : minSp || Number(so.unit_price || 0);
            const p2 = matchedSp ? Number(matchedSp.price_level2 || p1) : p1;
            const p3 = matchedSp ? Number(matchedSp.price_level3 || p2) : p2;
            return {
              service_order_id: so.id,
              service_id: so.service_id,
              rhic_code: s.rhic_code,
              service_name: s.name,
              service_type: s.service_type,
              quantity: so.quantity || 1,
              order_unit_price: so.unit_price,
              status: so.status,
              workflow_stage: so.workflow_stage,
              released_at: dr.released_at || null,
              ordered_by_name: ord ? ord.full_name : null,
              resolved_unit_price: p1,
              price_level1: p1,
              price_level2: p2,
              price_level3: p3,
            };
          }),
      ];
    }
    if (sql.includes('SELECT s.id AS service_id') && sql.includes("AND s.service_type = 'consultation'") && sql.includes('NOT EXISTS')) {
      const tgId = params[0] ? Number(params[0]) : null;
      const srvId = Number(params[1]);
      const vid = Number(params[2]);
      const s = targetState.services.find((x) => x.id === srvId && x.service_type === 'consultation' && (x.is_active ?? 1) === 1);
      if (!s) return [[]];
      const already = targetState.invoice_items.some((ii) => {
        const inv = targetState.invoices.find((i) => i.id === ii.invoice_id);
        return inv && inv.visit_id === vid && !['cancelled', 'refunded'].includes(inv.status) &&
          (ii.active_bill_key === `vcon:${vid}` || (ii.item_type === 'consultation' && (ii.service_id === s.id || ii.consultation_id)));
      });
      if (already) return [[]];
      const matchedSp = tgId ? targetState.service_prices.find((sp) => sp.service_id === s.id && sp.tariff_group_id === tgId) : null;
      const fbSp = targetState.service_prices.find((sp) => sp.service_id === s.id);
      const sp = matchedSp || fbSp || {};
      return [[{
        service_id: s.id,
        rhic_code: s.rhic_code,
        service_name: s.name,
        service_type: s.service_type,
        price_level1: Number(sp.price_level1 || 0),
        price_level2: Number(sp.price_level2 || sp.price_level1 || 0),
        price_level3: Number(sp.price_level3 || sp.price_level2 || sp.price_level1 || 0),
      }]];
    }
    if (sql.includes("source_type IN ('registration', 'admission_bed')") && sql.includes('FROM billing_events')) {
      const vid = Number(params[0]);
      return [
        (targetState.billing_events || []).filter(
          (ev) => ev.visit_id === vid && ev.status === 'pending_invoice' && ev.active_source_key && ['registration', 'admission_bed'].includes(ev.source_type)
        ),
      ];
    }
    if (sql.includes('FROM consultations c LEFT JOIN users u_doc ON u_doc.id = c.doctor_id WHERE c.visit_id = ?')) {
      const vid = Number(params[0]);
      const activeKeys = new Set(targetState.invoice_items.map((ii) => ii.active_bill_key).filter(Boolean));
      return [
        targetState.consultations
          .filter((c) => c.visit_id === vid && ['finalized', 'amended'].includes(c.status) && !activeKeys.has(`con:${c.id}`))
          .map((c) => {
            const doc = targetState.users.find((u) => u.id === c.doctor_id);
            return { consultation_id: c.id, doctor_id: c.doctor_id, doctor_name: doc ? doc.full_name : null, status: c.status, finalized_at: c.finalized_at, created_at: c.created_at };
          }),
      ];
    }

    // Line source locks during createInvoice / addDraftInvoiceItem
    if (
      sql.includes('SELECT id, patient_id, payer_type, patient_insurance_id, status FROM visits WHERE id = ? FOR UPDATE') ||
      (sql.includes('COALESCE(v.payment_gate_enforced, 0) AS payment_gate_enforced') && sql.includes('FROM visits v') && sql.includes('WHERE v.id = ? FOR UPDATE'))
    ) {
      return [
        targetState.visits
          .filter((v) => v.id === Number(params[0]))
          .map((v) => {
            const p = targetState.patients.find((x) => x.id === v.patient_id) || {};
            return {
              ...v,
              payment_gate_enforced: targetState.enforcePaymentGates ? (v.payment_gate_enforced ?? 1) : 0,
              tariff_level: v.tariff_level ?? 1,
              patient_tariff_group_id: p.tariff_group_id ?? null,
              nationality_group: p.nationality_group ?? 'RWANDAN',
            };
          }),
      ];
    }
    if (sql.includes('FROM prescription_dispensations pd INNER JOIN prescriptions pr') && sql.includes('WHERE pd.id = ? FOR UPDATE')) {
      const pd = targetState.prescription_dispensations.find((x) => x.id === Number(params[0]));
      if (!pd) return [[]];
      const pr = targetState.prescriptions.find((x) => x.id === pd.prescription_id) || {};
      const dr = targetState.drugs.find((d) => d.id === pd.drug_id) || {};
      return [[{ ...pd, visit_id: pr.visit_id, unit_price: pr.unit_price, drug_name: dr.name, drug_unit: dr.unit }]];
    }
    if (
      sql.includes('AS resolved_price FROM service_orders so INNER JOIN services s') ||
      (sql.includes('AS price_level1') && sql.includes('FROM service_orders so') && sql.includes('INNER JOIN services s'))
    ) {
      const tgId = params[0] ? Number(params[0]) : null;
      const so = targetState.service_orders.find((x) => x.id === Number(params[1]));
      if (!so) return [[]];
      const s = targetState.services.find((x) => x.id === so.service_id) || {};
      const matchedSp = tgId ? targetState.service_prices.find((sp) => sp.service_id === s.id && sp.tariff_group_id === tgId) : null;
      const defaultSp = targetState.service_prices.find((sp) => sp.service_id === s.id && sp.tariff_group_id === 1);
      const anySps = targetState.service_prices.filter((sp) => sp.service_id === s.id);
      const minSp = anySps.length > 0 ? Math.min(...anySps.map((x) => Number(x.price_level1))) : 0;
      const sp = matchedSp || defaultSp;
      const p1 = sp ? Number(sp.price_level1) : minSp || Number(so.unit_price || 0);
      const p2 = sp ? Number(sp.price_level2 || p1) : p1;
      const p3 = sp ? Number(sp.price_level3 || p1) : p1;
      return [[{ ...so, service_name: s.name, service_type: s.service_type, rhic_code: s.rhic_code, resolved_price: p1, price_level1: p1, price_level2: p2, price_level3: p3 }]];
    }
    if (sql.includes('SELECT id, visit_id, status FROM consultations WHERE id = ? FOR UPDATE')) {
      return [targetState.consultations.filter((c) => c.id === Number(params[0]))];
    }

    // Invoices CRUD
    if (sql.includes('SELECT COUNT(*) AS total FROM invoices i INNER JOIN visits v')) {
      let list = [...targetState.invoices];
      let idx = 0;
      if (sql.includes('i.invoice_no LIKE ?')) {
        const pat = params[idx];
        idx += 4;
        list = list.filter((i) => {
          const v = targetState.visits.find((x) => x.id === i.visit_id) || {};
          const p = targetState.patients.find((x) => x.id === (i.patient_id || v.patient_id)) || {};
          return likeMatches(i.invoice_no, pat) || likeMatches(p.full_name || '', pat) || likeMatches(p.patient_no || '', pat) || likeMatches(v.visit_no || '', pat);
        });
      }
      if (sql.includes('i.status = ?')) {
        const st = params[idx++];
        list = list.filter((i) => i.status === st);
      }
      if (sql.includes('i.payer_type = ?')) {
        const pt = params[idx++];
        list = list.filter((i) => i.payer_type === pt);
      }
      if (sql.includes('COALESCE(i.patient_id, v.patient_id) = ?')) {
        const pid = Number(params[idx++]);
        list = list.filter((i) => {
          const v = targetState.visits.find((x) => x.id === i.visit_id) || {};
          return (i.patient_id || v.patient_id) === pid;
        });
      }
      if (sql.includes('i.visit_id = ?')) {
        const vid = Number(params[idx++]);
        list = list.filter((i) => i.visit_id === vid);
      }
      if (sql.includes("i.status NOT IN ('cancelled', 'paid', 'draft')")) {
        list = list.filter((i) => !['cancelled', 'paid', 'draft'].includes(i.status));
      }
      return [[{ total: list.length }]];
    }
    if (sql.includes('FROM invoices i INNER JOIN visits v') && (sql.includes('WHERE i.id = ? LIMIT 1') || sql.includes('LIMIT ? OFFSET ?'))) {
      const enrichInv = (i) => {
        const v = targetState.visits.find((x) => x.id === i.visit_id) || {};
        const pid = i.patient_id || v.patient_id;
        const p = targetState.patients.find((x) => x.id === pid) || {};
        const ins = i.insurer_id ? targetState.insurers.find((x) => x.id === i.insurer_id) : null;
        const pi = i.patient_insurance_id ? targetState.patient_insurances.find((x) => x.id === i.patient_insurance_id) : null;
        const uIss = i.issued_by ? targetState.users.find((u) => u.id === i.issued_by) : null;
        const uCan = i.cancelled_by ? targetState.users.find((u) => u.id === i.cancelled_by) : null;
        const uCre = i.created_by ? targetState.users.find((u) => u.id === i.created_by) : null;
        const recPays = targetState.payments.filter((pay) => pay.invoice_id === i.id && pay.status !== 'reversed');
        return {
          ...i,
          visit_no: v.visit_no || null,
          visit_type: v.visit_type || null,
          visit_status: v.status || null,
          visit_patient_id: v.patient_id || null,
          patient_no: p.patient_no || null,
          patient_name: p.full_name || null,
          patient_phone: p.phone || null,
          insurer_name: ins ? ins.name : null,
          copay_percent: ins ? ins.copay_percent : null,
          card_number: pi ? pi.card_number : null,
          issued_by_name: uIss ? uIss.full_name : null,
          cancelled_by_name: uCan ? uCan.full_name : null,
          created_by_name: uCre ? uCre.full_name : null,
          paid_patient: recPays.filter((pay) => pay.method !== 'insurance' && pay.payment_type !== 'insurance').reduce((s, pay) => s + (pay.payment_direction === 'outflow' ? -Number(pay.amount || 0) : Number(pay.amount || 0)), 0),
          paid_insurance: recPays.filter((pay) => pay.method === 'insurance' || pay.payment_type === 'insurance').reduce((s, pay) => s + (pay.payment_direction === 'outflow' ? -Number(pay.amount || 0) : Number(pay.amount || 0)), 0),
          paid_total: recPays.reduce((s, pay) => s + (pay.payment_direction === 'outflow' ? -Number(pay.amount || 0) : Number(pay.amount || 0)), 0),
          item_count: targetState.invoice_items.filter((ii) => ii.invoice_id === i.id).length,
          claim_count: targetState.insurance_claims.filter((ic) => ic.invoice_id === i.id && ic.status !== 'cancelled').length,
        };
      };
      if (sql.includes('WHERE i.id = ? LIMIT 1')) {
        return [targetState.invoices.filter((i) => i.id === Number(params[0])).map(enrichInv)];
      }
      let list = [...targetState.invoices];
      let idx = 0;
      if (sql.includes('i.invoice_no LIKE ?')) {
        const pat = params[idx];
        idx += 4;
        list = list.filter((i) => {
          const v = targetState.visits.find((x) => x.id === i.visit_id) || {};
          const p = targetState.patients.find((x) => x.id === (i.patient_id || v.patient_id)) || {};
          return likeMatches(i.invoice_no, pat) || likeMatches(p.full_name || '', pat) || likeMatches(p.patient_no || '', pat) || likeMatches(v.visit_no || '', pat);
        });
      }
      if (sql.includes('i.status = ?')) list = list.filter((i) => i.status === params[idx++]);
      if (sql.includes('i.payer_type = ?')) list = list.filter((i) => i.payer_type === params[idx++]);
      if (sql.includes('COALESCE(i.patient_id, v.patient_id) = ?')) {
        const pid = Number(params[idx++]);
        list = list.filter((i) => {
          const v = targetState.visits.find((x) => x.id === i.visit_id) || {};
          return (i.patient_id || v.patient_id) === pid;
        });
      }
      if (sql.includes('i.visit_id = ?')) list = list.filter((i) => i.visit_id === Number(params[idx++]));
      if (sql.includes("i.status NOT IN ('cancelled', 'paid', 'draft')")) {
        list = list.filter((i) => !['cancelled', 'paid', 'draft'].includes(i.status));
      }
      const limit = Number(params[idx++]);
      const offset = Number(params[idx++]);
      return [list.slice().sort((a, b) => b.id - a.id).slice(offset, offset + limit).map(enrichInv)];
    }

    if (sql.includes('SELECT * FROM invoices WHERE id = ? FOR UPDATE')) {
      return [targetState.invoices.filter((i) => i.id === Number(params[0]))];
    }
    if (sql.startsWith('INSERT INTO invoices (')) {
      const id = targetState.nextIds.invoices++;
      const issued = sql.includes('NOW(), ?, ?,');
      targetState.invoices.push({
        id,
        invoice_no: params[0],
        visit_id: Number(params[1]),
        patient_id: Number(params[2]),
        payer_type: params[3],
        patient_insurance_id: params[4] ? Number(params[4]) : null,
        insurer_id: params[5] ? Number(params[5]) : null,
        subtotal_amount: Number(params[6]),
        discount_amount: Number(params[7]),
        adjustment_amount: 0,
        total_amount: Number(params[8]),
        insurance_amount: Number(params[9]),
        patient_amount: Number(params[10]),
        uncovered_amount: Number(params[11] || 0),
        status: params[12],
        due_date: params[13],
        issued_by: params[14] ? Number(params[14]) : null,
        issued_at: issued ? new Date().toISOString() : null,
        cancelled_by: null,
        cancelled_at: null,
        cancellation_reason: null,
        notes: params[15],
        created_by: Number(params[16]),
        created_at: new Date().toISOString(),
      });
      return [{ insertId: id }];
    }
    if (sql.startsWith("UPDATE invoices SET status = 'issued'")) {
      const inv = targetState.invoices.find((i) => i.id === Number(params[2]));
      if (inv) {
        inv.status = 'issued';
        if (params[0]) inv.due_date = params[0];
        inv.issued_by = Number(params[1]);
        inv.issued_at = new Date().toISOString();
      }
      return [{ affectedRows: inv ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE invoices SET subtotal_amount = ?, total_amount = ?')) {
      const inv = targetState.invoices.find((i) => i.id === Number(params[4]));
      if (inv) {
        inv.subtotal_amount = Number(params[0]);
        inv.total_amount = Number(params[1]);
        inv.insurance_amount = Number(params[2]);
        inv.patient_amount = Number(params[3]);
      }
      return [{ affectedRows: inv ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE invoices SET adjustment_amount = ?, total_amount = ?, insurance_amount = ?, patient_amount = ?, status = ? WHERE id = ?')) {
      const inv = targetState.invoices.find((i) => i.id === Number(params[5]));
      if (inv) {
        inv.adjustment_amount = Number(params[0]);
        inv.total_amount = Number(params[1]);
        inv.insurance_amount = Number(params[2]);
        inv.patient_amount = Number(params[3]);
        inv.status = params[4];
      }
      return [{ affectedRows: inv ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE invoices SET subtotal_amount = ?, discount_amount = ?, adjustment_amount = ?')) {
      const inv = targetState.invoices.find((i) => i.id === Number(params[7]));
      if (inv) {
        inv.subtotal_amount = Number(params[0]);
        inv.discount_amount = Number(params[1]);
        inv.adjustment_amount = Number(params[2]);
        inv.total_amount = Number(params[3]);
        inv.insurance_amount = Number(params[4]);
        inv.patient_amount = Number(params[5]);
        inv.status = params[6];
      }
      return [{ affectedRows: inv ? 1 : 0 }];
    }
    if (sql.startsWith("UPDATE invoices SET status = 'cancelled'")) {
      const inv = targetState.invoices.find((i) => i.id === Number(params[2]));
      if (inv) {
        inv.status = 'cancelled';
        inv.cancelled_by = Number(params[0]);
        inv.cancelled_at = new Date().toISOString();
        inv.cancellation_reason = params[1];
      }
      return [{ affectedRows: inv ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE invoices SET status = ? WHERE id = ?')) {
      const inv = targetState.invoices.find((i) => i.id === Number(params[1]));
      if (inv) inv.status = params[0];
      return [{ affectedRows: inv ? 1 : 0 }];
    }

    if (sql.startsWith('INSERT INTO invoice_items (')) {
      const key = params[8];
      if (key && targetState.invoice_items.some((ii) => ii.active_bill_key === key)) {
        const err = new Error('Duplicate active_bill_key');
        err.code = 'ER_DUP_ENTRY';
        throw err;
      }
      const id = targetState.nextIds.invoice_items++;
      targetState.invoice_items.push({
        id,
        invoice_id: Number(params[0]),
        item_type: params[1],
        service_order_id: params[2],
        prescription_id: params[3],
        dispensation_id: params[4],
        consultation_id: params[5],
        service_id: params[6],
        drug_id: params[7],
        active_bill_key: key,
        description: params[9],
        quantity: Number(params[10]),
        unit_price: Number(params[11]),
        discount_amount: 0,
        line_total: Number(params[12]),
        eligible_amount: Number(params[13] ?? params[12]),
        insurance_share: Number(params[14]),
        patient_share: Number(params[15]),
        uncovered_amount: Number(params[16] || 0),
        payer_allocation_notes: params[17] || null,
        created_by: Number(params[18]),
        created_at: new Date().toISOString(),
      });
      return [{ insertId: id }];
    }
    if (sql.includes('FROM invoice_items ii LEFT JOIN users u ON u.id = ii.created_by WHERE ii.invoice_id = ?')) {
      return [
        targetState.invoice_items
          .filter((ii) => ii.invoice_id === Number(params[0]))
          .map((ii) => {
            const u = targetState.users.find((x) => x.id === ii.created_by);
            return { ...ii, created_by_name: u ? u.full_name : null };
          }),
      ];
    }
    if (sql.startsWith('UPDATE invoice_items SET active_bill_key = NULL WHERE invoice_id = ?')) {
      targetState.invoice_items.filter((ii) => ii.invoice_id === Number(params[0])).forEach((ii) => { ii.active_bill_key = null; });
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('UPDATE invoice_items SET active_bill_key = NULL WHERE id = ?')) {
      targetState.invoice_items.filter((ii) => ii.id === Number(params[0])).forEach((ii) => { ii.active_bill_key = null; });
      return [{ affectedRows: 1 }];
    }

    if (sql.startsWith('INSERT INTO invoice_adjustments (')) {
      const id = targetState.nextIds.invoice_adjustments++;
      targetState.invoice_adjustments.push({
        id,
        adjustment_no: params[0],
        invoice_id: Number(params[1]),
        adjustment_type: params[2],
        amount: Number(params[3]),
        reason: params[4],
        created_by: Number(params[5]),
        created_at: new Date().toISOString(),
      });
      return [{ insertId: id }];
    }
    if (sql.includes('FROM invoice_adjustments ia LEFT JOIN users u')) {
      return [
        targetState.invoice_adjustments
          .filter((a) => a.invoice_id === Number(params[0]))
          .sort((a, b) => b.id - a.id)
          .map((a) => ({ ...a, created_by_name: targetState.users.find((u) => u.id === a.created_by)?.full_name || null })),
      ];
    }

    // Payments & Receipts
    if (sql.includes('SELECT id, invoice_id FROM payments WHERE client_request_id = ?')) {
      return [targetState.payments.filter((p) => p.client_request_id === params[0])];
    }
    if (sql.includes('AS paid_total,') && sql.includes("WHERE invoice_id = ? AND status = 'recorded'")) {
      const rec = targetState.payments.filter((p) => p.invoice_id === Number(params[0]) && p.status !== 'reversed');
      const signed = (p) => (p.payment_direction === 'outflow' ? -Number(p.amount || 0) : Number(p.amount || 0));
      return [[{
        paid_total: rec.reduce((s, p) => s + signed(p), 0),
        paid_patient: rec.filter((p) => p.method !== 'insurance' && p.payment_type !== 'insurance').reduce((s, p) => s + signed(p), 0),
        paid_insurance: rec.filter((p) => p.method === 'insurance' || p.payment_type === 'insurance').reduce((s, p) => s + signed(p), 0),
      }]];
    }
    if (sql.includes('AS pending_patient') && sql.includes('FROM payments')) {
      const pend = targetState.payments.filter(
        (p) => p.invoice_id === Number(params[0]) && p.status === 'recorded' && p.approval_status === 'pending_approval'
      );
      return [[{
        pending_patient: pend.filter((p) => p.method !== 'insurance' && p.payment_type !== 'insurance').reduce((s, p) => s + Number(p.amount || 0), 0),
        pending_insurance: pend.filter((p) => p.method === 'insurance' || p.payment_type === 'insurance').reduce((s, p) => s + Number(p.amount || 0), 0),
        pending_total: pend.reduce((s, p) => s + Number(p.amount || 0), 0),
      }]];
    }
    if (sql.includes('AS paid_net') && sql.includes('FROM payments WHERE invoice_id = ?')) {
      const rec = targetState.payments.filter(
        (p) => p.invoice_id === Number(params[0]) && p.status !== 'reversed' && (p.approval_status || 'approved') === 'approved'
      );
      return [[{ paid_net: rec.reduce((s, p) => s + (p.payment_direction === 'outflow' ? -Number(p.amount || 0) : Number(p.amount || 0)), 0) }]];
    }
    if (sql.includes('AS net_paid FROM payments WHERE invoice_id = ?')) {
      const rec = targetState.payments.filter((p) => p.invoice_id === Number(params[0]) && p.status !== 'reversed');
      return [[{ net_paid: rec.reduce((s, p) => s + (p.payment_direction === 'outflow' ? -Number(p.amount || 0) : Number(p.amount || 0)), 0) }]];
    }
    if (sql.includes('AS paid_total FROM payments WHERE invoice_id = ?')) {
      const rec = targetState.payments.filter(
        (p) => p.invoice_id === Number(params[0]) && p.status !== 'reversed' && (p.approval_status || 'approved') === 'approved'
      );
      return [[{ paid_total: rec.reduce((s, p) => s + (p.payment_direction === 'outflow' ? -Number(p.amount || 0) : Number(p.amount || 0)), 0) }]];
    }
    if (sql.includes('AS already_refunded') && sql.includes('FROM payments WHERE refunded_payment_id = ?')) {
      const refs = targetState.payments.filter((p) => p.refunded_payment_id === Number(params[0]) && p.status === 'recorded' && p.transaction_kind === 'refund');
      return [[{ already_refunded: refs.reduce((s, p) => s + Number(p.amount || 0), 0) }]];
    }
    if (sql.includes('AS refund_cnt') && sql.includes('refunded_payment_id = ?')) {
      const refs = targetState.payments.filter((p) => p.refunded_payment_id === Number(params[0]) && p.status === 'recorded' && p.transaction_kind === 'refund');
      return [[{ refund_cnt: refs.length, refunded_total: refs.reduce((s, p) => s + Number(p.amount || 0), 0) }]];
    }
    if (sql.includes('SELECT COUNT(*) AS cnt FROM payments WHERE invoice_id = ?')) {
      return [[{ cnt: targetState.payments.filter((p) => p.invoice_id === Number(params[0]) && p.status !== 'reversed').length }]];
    }
    if (sql.startsWith('INSERT INTO payments (')) {
      const id = targetState.nextIds.payments++;
      if (sql.includes("'advance_allocation'")) {
        targetState.payments.push({
          id,
          invoice_id: Number(params[0]),
          payment_type: 'patient',
          transaction_kind: 'advance_allocation',
          payment_direction: 'inflow',
          claim_id: null,
          shift_id: null,
          deposit_id: Number(params[1]),
          refunded_payment_id: null,
          payer_name: params[2],
          amount: Number(params[3]),
          method: params[4],
          payment_reference: params[5],
          notes: params[6],
          client_request_id: null,
          received_by: Number(params[7]),
          receipt_no: params[8],
          status: 'recorded',
          paid_at: new Date().toISOString(),
          reversed_by: null,
          reversed_at: null,
          reversal_reason: null,
        });
        return [{ insertId: id }];
      }
      if (sql.includes("'refund'")) {
        targetState.payments.push({
          id,
          invoice_id: Number(params[0]),
          payment_type: params[1],
          transaction_kind: 'refund',
          payment_direction: 'outflow',
          claim_id: null,
          shift_id: params[2] ? Number(params[2]) : null,
          deposit_id: null,
          refunded_payment_id: Number(params[3]),
          payer_name: params[4],
          amount: Number(params[5]),
          method: params[6],
          payment_reference: params[7],
          notes: params[8],
          client_request_id: null,
          received_by: Number(params[9]),
          receipt_no: params[10],
          status: 'recorded',
          paid_at: new Date().toISOString(),
          reversed_by: null,
          reversed_at: null,
          reversal_reason: params[11] || null,
        });
        return [{ insertId: id }];
      }
      if (params[9] && targetState.payments.some((p) => p.client_request_id === params[9])) {
        const err = new Error('Duplicate client_request_id');
        err.code = 'ER_DUP_ENTRY';
        throw err;
      }
      targetState.payments.push({
        id,
        invoice_id: Number(params[0]),
        payment_type: params[1],
        transaction_kind: 'payment',
        payment_direction: 'inflow',
        claim_id: params[2] ? Number(params[2]) : null,
        shift_id: params[3] ? Number(params[3]) : null,
        deposit_id: null,
        refunded_payment_id: null,
        payer_name: params[4],
        amount: Number(params[5]),
        method: params[6],
        payment_reference: params[7],
        notes: params[8],
        client_request_id: params[9],
        received_by: Number(params[10]),
        receipt_no: params[11],
        status: 'recorded',
        approval_status: 'pending_approval',
        approved_by: null,
        approved_at: null,
        rejected_by: null,
        rejected_at: null,
        rejection_reason: null,
        gl_journal_entry_id: null,
        cash_resolution_status: 'not_applicable',
        paid_at: new Date().toISOString(),
        reversed_by: null,
        reversed_at: null,
        reversal_reason: null,
      });
      return [{ insertId: id }];
    }
    if (sql.includes('SELECT * FROM payments WHERE id = ? FOR UPDATE')) {
      return [targetState.payments.filter((p) => p.id === Number(params[0]))];
    }
    if (sql.startsWith("UPDATE payments SET approval_status = 'approved'")) {
      const p = targetState.payments.find((x) => x.id === Number(params[2]));
      if (p) {
        p.approval_status = 'approved';
        p.approved_by = Number(params[0]);
        p.approved_at = new Date().toISOString();
        if (params[1]) p.notes = params[1];
      }
      return [{ affectedRows: p ? 1 : 0 }];
    }
    if (sql.startsWith("UPDATE payments SET approval_status = 'rejected'")) {
      const p = targetState.payments.find((x) => x.id === Number(params[3]));
      if (p) {
        p.approval_status = 'rejected';
        p.rejected_by = Number(params[0]);
        p.rejected_at = new Date().toISOString();
        p.rejection_reason = params[1];
        p.cash_resolution_status = params[2];
      }
      return [{ affectedRows: p ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE payments SET gl_journal_entry_id = ? WHERE id = ?')) {
      const p = targetState.payments.find((x) => x.id === Number(params[1]));
      if (p) p.gl_journal_entry_id = Number(params[0]);
      return [{ affectedRows: p ? 1 : 0 }];
    }
    if (sql.includes('SELECT id FROM patients WHERE id = ? LIMIT 1')) {
      return [targetState.patients.filter((p) => p.id === Number(params[0])).map((p) => ({ id: p.id }))];
    }
    if (sql.includes('SELECT id, patient_id FROM invoices WHERE id = ? LIMIT 1')) {
      return [targetState.invoices.filter((i) => i.id === Number(params[0])).map((i) => ({ id: i.id, patient_id: i.patient_id }))];
    }
    if (sql.startsWith("UPDATE patient_deposits SET approval_status = 'approved'")) {
      const dep = targetState.patient_deposits.find((d) => d.id === Number(params[2]));
      if (dep) {
        dep.approval_status = 'approved';
        dep.approved_by = Number(params[0]);
        dep.approved_at = new Date().toISOString();
      }
      return [{ affectedRows: dep ? 1 : 0 }];
    }
    if (sql.includes('FROM invoice_item_payment_allocations')) {
      return [[]];
    }
    if (sql.startsWith('INSERT INTO invoice_item_payment_allocations') || sql.startsWith('UPDATE invoice_item_payment_allocations')) {
      return [{ affectedRows: 1, insertId: 1 }];
    }
    if (sql.includes('FROM user_roles ur') && sql.includes('payment_approval_limits')) {
      const uid = Number(params[0]);
      const uRoles = targetState.user_roles
        .filter((ur) => Number(ur.user_id) === uid)
        .map((ur) => targetState.roles.find((r) => r.id === ur.role_id))
        .filter(Boolean);
      return [uRoles.map((r) => ({ id: r.id, name: r.name, max_approval_amount: null, is_unlimited: r.name === 'director_of_finance' ? 1 : 0 }))];
    }
    if (sql.includes('FROM payment_approval_limits')) {
      return [[]];
    }
    if (sql.startsWith('SELECT id, patient_id FROM visits WHERE id = ?')) {
      const v = (targetState.visits || []).find((x) => Number(x.id) === Number(params[0]));
      return [v ? [{ id: v.id, patient_id: v.patient_id }] : []];
    }
    if (sql.startsWith('INSERT INTO hospital_payment_arrangements')) {
      targetState.paymentArrangements = targetState.paymentArrangements || [];
      const id = targetState.paymentArrangements.length + 1;
      targetState.paymentArrangements.push({
        id,
        arrangement_no: params[0],
        patient_id: Number(params[1]),
        visit_id: params[2] ? Number(params[2]) : null,
        admission_id: params[3] ? Number(params[3]) : null,
        invoice_id: params[4] ? Number(params[4]) : null,
        arrangement_type: params[5],
        scope_type: params[6],
        max_arrangement_amount: Number(params[7]),
        utilized_amount: 0,
        minimum_upfront_percent: Number(params[8]),
        minimum_upfront_amount: Number(params[9]),
        reason: params[10],
        conditions_notes: params[11],
        allow_all_services: Number(params[12] || 0),
        allowed_service_categories: params[13] || null,
        is_discharge_scope: Number(params[14] || 0),
        status: 'pending',
        requested_by: Number(params[15]),
        valid_from: new Date().toISOString(),
        valid_until: params[16] || null,
      });
      return [{ insertId: id }];
    }
    if (sql.includes('UPDATE hospital_payment_arrangements') && sql.includes("status = 'approved'")) {
      const arr = (targetState.paymentArrangements || []).find((a) => a.id === Number(params[2]));
      if (arr) {
        arr.status = 'approved';
        arr.approved_by = Number(params[0]);
        arr.approved_at = new Date().toISOString();
      }
      return [{ affectedRows: arr ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE invoices SET payment_arrangement_id = ?')) {
      const inv = targetState.invoices.find((i) => i.id === Number(params[1]));
      if (inv) inv.payment_arrangement_id = Number(params[0]);
      return [{ affectedRows: inv ? 1 : 0 }];
    }
    if (sql.includes('FROM payment_arrangement_usages')) {
      return [[]];
    }
    if (sql.includes('FROM hospital_payment_arrangements')) {
      const list = targetState.paymentArrangements || [];
      if (sql.includes('WHERE id = ?')) {
        return [list.filter((a) => a.id === Number(params[0]))];
      }
      if (sql.includes('WHERE hpa.patient_id = ?')) {
        return [list.filter((a) => a.patient_id === Number(params[0]))];
      }
      return [list];
    }
    if (sql.startsWith('UPDATE payments SET shift_id = ? WHERE id = ?')) {
      const p = targetState.payments.find((x) => x.id === Number(params[1]));
      if (p) p.shift_id = Number(params[0]);
      return [{ affectedRows: p ? 1 : 0 }];
    }
    if (sql.startsWith("UPDATE payments SET status = 'reversed'")) {
      const p = targetState.payments.find((x) => x.id === Number(params[2]));
      if (p) {
        p.status = 'reversed';
        p.reversed_by = Number(params[0]);
        p.reversed_at = new Date().toISOString();
        p.reversal_reason = params[1];
      }
      return [{ affectedRows: p ? 1 : 0 }];
    }
    if (sql.includes('FROM payments pay LEFT JOIN users u_rec ON u_rec.id = pay.received_by') && sql.includes('WHERE pay.invoice_id = ?')) {
      return [
        targetState.payments
          .filter((p) => p.invoice_id === Number(params[0]))
          .sort((a, b) => b.id - a.id)
          .map((p) => ({
            ...p,
            received_by_name: targetState.users.find((u) => u.id === p.received_by)?.full_name || null,
            reversed_by_name: p.reversed_by ? targetState.users.find((u) => u.id === p.reversed_by)?.full_name || null : null,
          })),
      ];
    }
    if (sql.includes('FROM payments pay LEFT JOIN users u_rec ON u_rec.id = pay.received_by WHERE pay.claim_id = ?')) {
      return [
        targetState.payments
          .filter((p) => p.claim_id === Number(params[0]))
          .map((p) => ({ ...p, received_by_name: targetState.users.find((u) => u.id === p.received_by)?.full_name || null })),
      ];
    }
    if (sql.includes('SELECT COUNT(*) AS total FROM payments pay INNER JOIN invoices i')) {
      let list = [...targetState.payments];
      let idx = 0;
      if (sql.includes('pay.method = ?')) list = list.filter((p) => p.method === params[idx++]);
      if (sql.includes('pay.status = ?')) list = list.filter((p) => p.status === params[idx++]);
      if (sql.includes('pay.payment_type = ?')) list = list.filter((p) => p.payment_type === params[idx++]);
      return [[{ total: list.length }]];
    }
    if (sql.includes('FROM payments pay INNER JOIN invoices i ON i.id = pay.invoice_id')) {
      let list = [...targetState.payments];
      let idx = 0;
      if (sql.includes('pay.method = ?')) list = list.filter((p) => p.method === params[idx++]);
      if (sql.includes('pay.status = ?')) list = list.filter((p) => p.status === params[idx++]);
      if (sql.includes('pay.payment_type = ?')) list = list.filter((p) => p.payment_type === params[idx++]);
      const limit = Number(params[idx++]);
      const offset = Number(params[idx++]);
      return [
        list.slice().sort((a, b) => b.id - a.id).slice(offset, offset + limit).map((p) => {
          const i = targetState.invoices.find((x) => x.id === p.invoice_id) || {};
          const v = targetState.visits.find((x) => x.id === i.visit_id) || {};
          const pt = targetState.patients.find((x) => x.id === (i.patient_id || v.patient_id)) || {};
          return {
            ...p,
            invoice_no: i.invoice_no,
            visit_id: i.visit_id,
            patient_id: pt.id,
            patient_no: pt.patient_no,
            patient_name: pt.full_name,
            received_by_name: targetState.users.find((u) => u.id === p.received_by)?.full_name || null,
            reversed_by_name: p.reversed_by ? targetState.users.find((u) => u.id === p.reversed_by)?.full_name || null : null,
          };
        }),
      ];
    }

    // Insurance claims
    if (sql.includes('SELECT COUNT(*) AS cnt FROM insurance_claims WHERE invoice_id = ?')) {
      return [[{ cnt: targetState.insurance_claims.filter((c) => c.invoice_id === Number(params[0]) && !['cancelled', 'rejected'].includes(c.status)).length }]];
    }
    if (sql.includes('SELECT * FROM insurance_claims WHERE id = ? FOR UPDATE')) {
      return [targetState.insurance_claims.filter((c) => c.id === Number(params[0]))];
    }
    if (sql.startsWith('INSERT INTO insurance_claims (')) {
      const isResub = sql.includes('parent_claim_id');
      const activeKey = isResub ? params[12] : params[11];
      if (activeKey && targetState.insurance_claims.some((c) => c.active_claim_key === activeKey)) {
        const err = new Error('Duplicate active_claim_key');
        err.code = 'ER_DUP_ENTRY';
        throw err;
      }
      const id = targetState.nextIds.insurance_claims++;
      targetState.insurance_claims.push({
        id,
        claim_no: params[0],
        invoice_id: Number(params[1]),
        visit_id: Number(params[2]),
        patient_id: Number(params[3]),
        insurer_id: Number(params[4]),
        plan_id: params[5] ? Number(params[5]) : null,
        patient_insurance_id: params[6] ? Number(params[6]) : null,
        claim_reference: params[7],
        supporting_doc_ref: params[8],
        preauth_reference: params[9],
        claimed_amount: Number(params[10]),
        approved_amount: 0,
        paid_amount: 0,
        disputed_amount: isResub ? Number(params[11] || 0) : 0,
        status: 'submitted',
        active_claim_key: activeKey,
        submission_notes: isResub ? params[13] : params[12],
        decision_reason: null,
        submitted_by: Number(isResub ? params[14] : params[13]),
        submitted_at: new Date().toISOString(),
        reviewed_by: null,
        reviewed_at: null,
        created_by: Number(isResub ? params[15] : params[14]),
        parent_claim_id: isResub && params[16] ? Number(params[16]) : null,
        resubmission_count: isResub ? Number(params[17] || 1) : 0,
        created_at: new Date().toISOString(),
      });
      return [{ insertId: id }];
    }
    if (sql.startsWith('UPDATE insurance_claims SET paid_amount = ?, status = ? WHERE id = ?')) {
      const c = targetState.insurance_claims.find((x) => x.id === Number(params[2]));
      if (c) {
        c.paid_amount = Number(params[0]);
        c.status = params[1];
      }
      return [{ affectedRows: c ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE insurance_claims SET status = ?, approved_amount = ?')) {
      const c = targetState.insurance_claims.find((x) => x.id === Number(params[6]));
      if (c) {
        c.status = params[0];
        c.approved_amount = Number(params[1]);
        if (params[2]) c.claim_reference = params[2];
        if (params[3]) c.decision_reason = params[3];
        c.active_claim_key = params[4];
        c.reviewed_by = Number(params[5]);
        c.reviewed_at = new Date().toISOString();
      }
      return [{ affectedRows: c ? 1 : 0 }];
    }
    if (sql.includes('FROM insurance_claims ic INNER JOIN insurers ins ON ins.id = ic.insurer_id') && sql.includes('WHERE ic.invoice_id = ?')) {
      return [
        targetState.insurance_claims
          .filter((c) => c.invoice_id === Number(params[0]))
          .sort((a, b) => b.id - a.id)
          .map((c) => ({
            ...c,
            insurer_name: targetState.insurers.find((x) => x.id === c.insurer_id)?.name || null,
            submitted_by_name: targetState.users.find((u) => u.id === c.submitted_by)?.full_name || null,
            reviewed_by_name: c.reviewed_by ? targetState.users.find((u) => u.id === c.reviewed_by)?.full_name || null : null,
          })),
      ];
    }
    if (sql.includes('SELECT COUNT(*) AS total FROM insurance_claims ic')) {
      return [[{ total: targetState.insurance_claims.length }]];
    }
    if (sql.includes('FROM patient_guardians') && sql.includes('WHERE guardian_user_id = ?')) {
      const gid = Number(params[0]);
      const rows = (targetState.patient_guardians || []).filter(
        (g) => Number(g.guardian_user_id) === gid && g.consent_status === 'active'
      );
      return [rows.map((g) => ({ patient_id: g.patient_id }))];
    }

    if (sql.includes('FROM insurance_claims ic INNER JOIN invoices i ON i.id = ic.invoice_id')) {
      const enrichClaim = (c) => {
        const i = targetState.invoices.find((x) => x.id === c.invoice_id) || {};
        const p = targetState.patients.find((x) => x.id === c.patient_id) || {};
        const ins = targetState.insurers.find((x) => x.id === c.insurer_id) || {};
        const pi = c.patient_insurance_id ? targetState.patient_insurances.find((x) => x.id === c.patient_insurance_id) : null;
        return {
          ...c,
          invoice_no: i.invoice_no,
          invoice_total: i.total_amount,
          patient_no: p.patient_no,
          patient_name: p.full_name,
          insurer_name: ins.name,
          card_number: pi ? pi.card_number : null,
          submitted_by_name: targetState.users.find((u) => u.id === c.submitted_by)?.full_name || null,
          reviewed_by_name: c.reviewed_by ? targetState.users.find((u) => u.id === c.reviewed_by)?.full_name || null : null,
        };
      };
      if (sql.includes('WHERE ic.id = ?')) {
        return [targetState.insurance_claims.filter((c) => c.id === Number(params[0])).map(enrichClaim)];
      }
      let list = [...targetState.insurance_claims];
      let idx = 0;
      if (sql.includes('ic.status = ?')) list = list.filter((c) => c.status === params[idx++]);
      if (sql.includes('ic.insurer_id = ?')) list = list.filter((c) => c.insurer_id === Number(params[idx++]));
      if (sql.includes('ic.patient_id = ?')) list = list.filter((c) => c.patient_id === Number(params[idx++]));
      const limit = Number(params[idx++] || 100);
      const offset = Number(params[idx++] || 0);
      return [
        list.slice().sort((a, b) => b.id - a.id).slice(offset, offset + limit).map(enrichClaim),
      ];
    }

    // Reconciliation queries
    if (sql.includes('AS active_invoice_count') && sql.includes('FROM invoices i')) {
      const act = targetState.invoices.filter((i) => !['draft', 'cancelled'].includes(i.status));
      const can = targetState.invoices.filter((i) => i.status === 'cancelled');
      return [[{
        active_invoice_count: act.length,
        subtotal_invoiced: act.reduce((s, i) => s + Number(i.subtotal_amount ?? i.total_amount ?? 0), 0),
        discount_total: act.reduce((s, i) => s + Number(i.discount_amount || 0), 0),
        adjustment_net: act.reduce((s, i) => s + Number(i.adjustment_amount || 0), 0),
        total_invoiced: act.reduce((s, i) => s + Number(i.total_amount || 0), 0),
        patient_billed: act.reduce((s, i) => s + Number(i.patient_amount || 0), 0),
        insurance_billed: act.reduce((s, i) => s + Number(i.insurance_amount || 0), 0),
        issued_count: act.filter((i) => ['issued', 'pending'].includes(i.status)).length,
        partial_count: act.filter((i) => i.status === 'partial').length,
        paid_count: act.filter((i) => i.status === 'paid').length,
        cancelled_count: can.length,
        cancelled_amount: can.reduce((s, i) => s + Number(i.total_amount || 0), 0),
      }]];
    }
    if (sql.includes('AS collected_count') && sql.includes('FROM payments p')) {
      const rec = targetState.payments.filter((p) => p.status !== 'reversed');
      const rev = targetState.payments.filter((p) => p.status === 'reversed');
      const signed = (p) => (p.payment_direction === 'outflow' ? -Number(p.amount || 0) : Number(p.amount || 0));
      return [[{
        collected_count: rec.filter((p) => (p.payment_direction || 'inflow') === 'inflow').length,
        total_collected: rec.reduce((s, p) => s + signed(p), 0),
        patient_collected: rec.filter((p) => p.method !== 'insurance' && p.payment_type !== 'insurance').reduce((s, p) => s + signed(p), 0),
        insurance_collected: rec.filter((p) => p.method === 'insurance' || p.payment_type === 'insurance').reduce((s, p) => s + signed(p), 0),
        refunds_total: rec.filter((p) => p.transaction_kind === 'refund').reduce((s, p) => s + Number(p.amount || 0), 0),
        reversed_count: rev.length,
        reversed_amount: rev.reduce((s, p) => s + Number(p.amount || 0), 0),
      }]];
    }
    if (sql.includes('GROUP BY p.received_by, u.full_name')) {
      const map = new Map();
      for (const p of targetState.payments) {
        const uid = p.received_by;
        if (!map.has(uid)) {
          map.set(uid, {
            user_id: uid,
            cashier_name: targetState.users.find((u) => u.id === uid)?.full_name || 'Staff',
            collected_count: 0,
            collected_amount: 0,
            reversed_count: 0,
            reversed_amount: 0,
          });
        }
        const entry = map.get(uid);
        if (p.status === 'reversed') {
          entry.reversed_count += 1;
          entry.reversed_amount += Number(p.amount || 0);
        } else {
          if ((p.payment_direction || 'inflow') === 'inflow') entry.collected_count += 1;
          entry.collected_amount += p.payment_direction === 'outflow' ? -Number(p.amount || 0) : Number(p.amount || 0);
        }
      }
      return [Array.from(map.values())];
    }
    if (sql.includes('AS unpaid_invoice_count') && sql.includes('FROM invoices i')) {
      const unpaid = targetState.invoices.filter((i) => ['issued', 'pending', 'partial'].includes(i.status));
      let patOut = 0;
      let insOut = 0;
      let totOut = 0;
      const signed = (p) => (p.payment_direction === 'outflow' ? -Number(p.amount || 0) : Number(p.amount || 0));
      for (const i of unpaid) {
        const rec = targetState.payments.filter((p) => p.invoice_id === i.id && p.status !== 'reversed');
        const pPat = rec.filter((p) => p.method !== 'insurance' && p.payment_type !== 'insurance').reduce((s, p) => s + signed(p), 0);
        const pIns = rec.filter((p) => p.method === 'insurance' || p.payment_type === 'insurance').reduce((s, p) => s + signed(p), 0);
        const pTot = pPat + pIns;
        patOut += Math.max(0, Number(i.patient_amount || 0) - pPat);
        insOut += Math.max(0, Number(i.insurance_amount || 0) - pIns);
        totOut += Math.max(0, Number(i.total_amount || 0) - pTot);
      }
      return [[{ unpaid_invoice_count: unpaid.length, patient_outstanding: patOut, insurance_outstanding: insOut, total_outstanding: totOut }]];
    }
    if (sql.includes('AS total_claims') && sql.includes('FROM insurance_claims')) {
      const cls = targetState.insurance_claims;
      return [[{
        total_claims: cls.length,
        claimed_total: cls.filter((c) => !['cancelled', 'rejected'].includes(c.status)).reduce((s, c) => s + Number(c.claimed_amount || 0), 0),
        approved_total: cls.filter((c) => ['approved', 'partially_approved', 'partially_settled', 'settled'].includes(c.status)).reduce((s, c) => s + Number(c.approved_amount || 0), 0),
        received_total: cls.reduce((s, c) => s + Number(c.paid_amount || 0), 0),
        outstanding_approved_balance: cls.filter((c) => ['approved', 'partially_approved', 'partially_settled'].includes(c.status)).reduce((s, c) => s + Math.max(0, Number(c.approved_amount || 0) - Number(c.paid_amount || 0)), 0),
        rejected_total: cls.filter((c) => c.status === 'rejected').reduce((s, c) => s + Number(c.claimed_amount || 0), 0),
      }]];
    }
    if (sql.includes('GROUP BY ii.item_type')) {
      const map = new Map();
      for (const ii of targetState.invoice_items) {
        const inv = targetState.invoices.find((i) => i.id === ii.invoice_id);
        if (!inv || ['draft', 'cancelled'].includes(inv.status)) continue;
        const cat = ii.item_type || 'service';
        if (!map.has(cat)) map.set(cat, { category: cat, item_count: 0, billed_amount: 0 });
        const e = map.get(cat);
        e.item_count += 1;
        e.billed_amount += Number(ii.line_total || 0);
      }
      return [Array.from(map.values())];
    }

    // 6H-A Service catalog, billing_events & clinical billing hooks
    if (sql.includes('FROM billing_events WHERE active_source_key = ?')) {
      return [targetState.billing_events.filter((be) => be.active_source_key === params[0])];
    }
    if (sql.startsWith('INSERT INTO billing_events')) {
      if (params[7] && targetState.billing_events.some((be) => be.active_source_key === params[7])) {
        const err = new Error('ER_DUP_ENTRY: Duplicate active_source_key');
        err.code = 'ER_DUP_ENTRY';
        throw err;
      }
      const id = targetState.nextIds.billing_events++;
      targetState.billing_events.push({
        id,
        event_no: params[0],
        patient_id: Number(params[1]),
        visit_id: Number(params[2]),
        department_id: params[3] ? Number(params[3]) : null,
        source_module: params[4],
        source_type: params[5],
        source_id: Number(params[6]),
        active_source_key: params[7],
        service_id: params[8] ? Number(params[8]) : null,
        drug_id: params[9] ? Number(params[9]) : null,
        description: params[10],
        quantity: Number(params[11]),
        unit_price: Number(params[12]),
        currency: 'RWF',
        tariff_group_id: params[13] ? Number(params[13]) : null,
        tariff_snapshot_json: params[14] || null,
        gross_amount: Number(params[15]),
        status: params[16],
        invoice_id: null,
        invoice_item_id: null,
        performed_by: params[17] ? Number(params[17]) : null,
        performed_at: params[18] || new Date().toISOString(),
        created_by: params[19] ? Number(params[19]) : null,
        created_at: new Date().toISOString(),
      });
      return [{ insertId: id }];
    }
    if (sql.startsWith('UPDATE billing_events') && sql.includes("SET status = 'invoiced'")) {
      const invId = Number(params[0]);
      const iiId = Number(params[1]);
      const key = params[2];
      targetState.billing_events.filter((be) => be.active_source_key === key && ['pending_tariff', 'pending_invoice'].includes(be.status)).forEach((be) => {
        be.status = 'invoiced';
        be.invoice_id = invId;
        be.invoice_item_id = iiId;
      });
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('UPDATE billing_events') && sql.includes('active_source_key = NULL')) {
      const isCredited = sql.includes("status = 'credited'");
      const evId = Number(params[isCredited ? 2 : 3]);
      const be = targetState.billing_events.find((x) => x.id === evId);
      if (be) {
        be.status = isCredited ? 'credited' : params[0];
        be.active_source_key = null;
        be.cancelled_by = Number(params[isCredited ? 0 : 1]);
        be.cancelled_at = new Date().toISOString();
        be.cancellation_reason = params[isCredited ? 1 : 2];
      }
      return [{ affectedRows: be ? 1 : 0 }];
    }
    if (sql.includes('FROM billing_events') && sql.includes('WHERE invoice_id = ?')) {
      const invId = Number(params[0]);
      return [targetState.billing_events.filter((be) => be.invoice_id === invId).sort((a, b) => a.id - b.id)];
    }
    if (sql.startsWith('UPDATE billing_events') && sql.includes("SET status = CASE WHEN COALESCE(unit_price, 0) > 0 THEN 'pending_invoice'")) {
      const invId = Number(params[0]);
      let affected = 0;
      targetState.billing_events
        .filter((be) => be.invoice_id === invId && be.status === 'invoiced' && be.active_source_key && !be.cancelled_at && !be.cancelled_by)
        .forEach((be) => {
          be.status = Number(be.unit_price || 0) > 0 ? 'pending_invoice' : 'pending_tariff';
          be.invoice_id = null;
          be.invoice_item_id = null;
          affected += 1;
        });
      return [{ affectedRows: affected }];
    }
    if (sql.includes('FROM billing_events be') && sql.includes('WHERE be.visit_id = ?')) {
      const vid = Number(params[0]);
      const pendingOnly = sql.includes("be.status IN ('pending_tariff', 'pending_invoice')");
      return [targetState.billing_events
        .filter((be) => be.visit_id === vid && (!pendingOnly || ['pending_tariff', 'pending_invoice'].includes(be.status)))
        .map((be) => ({
          ...be,
          service_type: be.service_id ? targetState.services.find((s) => s.id === be.service_id)?.service_type || null : null,
          department_name: targetState.departments.find((d) => d.id === be.department_id)?.name || null,
          performed_by_name: targetState.users.find((u) => u.id === be.performed_by)?.full_name || null,
          invoice_no: targetState.invoices.find((i) => i.id === be.invoice_id)?.invoice_no || null,
        }))];
    }
    if (sql.includes('FROM visits v') && sql.includes('LEFT JOIN visit_insurance_snapshots vis')) {
      const v = targetState.visits.find((x) => x.id === Number(params[0]));
      if (!v) return [[]];
      const pi = v.patient_insurance_id ? targetState.patient_insurances.find((x) => x.id === v.patient_insurance_id) : null;
      const ins = pi ? targetState.insurers.find((x) => x.id === pi.insurer_id) : null;
      const vis = targetState.visit_insurance_snapshots.find((x) => x.visit_id === v.id);
      return [[{
        patient_insurance_id: v.patient_insurance_id || null,
        plan_id: vis?.plan_id || pi?.plan_id || null,
        tariff_group_id: ins?.tariff_group_id || null,
      }]];
    }
    if (sql.includes('FROM insurance_coverage_rules') && sql.includes('AND negotiated_tariff IS NOT NULL')) {
      const planId = Number(params[0]);
      const sid = Number(params[3]);
      const did = Number(params[4]);
      const match = targetState.insurance_coverage_rules.find((r) => r.plan_id === planId && r.is_active === 1 && Number(r.negotiated_tariff) > 0 && ((sid > 0 && r.service_id === sid) || (did > 0 && r.drug_id === did)));
      return [match ? [match] : []];
    }
    if (sql.includes('FROM service_prices') && sql.includes('AND tariff_group_id = ?')) {
      const sp = targetState.service_prices.find((p) => p.service_id === Number(params[0]) && p.tariff_group_id === Number(params[1]) && (p.is_active ?? 1) === 1);
      return [sp ? [sp] : []];
    }
    if (sql.includes('FROM service_prices') && sql.includes('ORDER BY tariff_group_id ASC')) {
      const sp = targetState.service_prices.filter((p) => p.service_id === Number(params[0]) && (p.is_active ?? 1) === 1 && Number(p.price_level1) > 0).sort((a, b) => a.tariff_group_id - b.tariff_group_id)[0];
      return [sp ? [sp] : []];
    }
    if (sql.includes('FROM services') && sql.includes('billing_trigger') && !sql.includes('rhic_code = ?') && !sql.includes('ORDER BY s.service_type')) {
      if (sql.includes("service_type = 'consultation'")) {
        const srvs = targetState.services.filter((s) => s.service_type === 'consultation' && (s.is_active ?? 1) === 1);
        const preferred = srvs.find((s) => params[0] && s.id === Number(params[0])) || srvs[0];
        return [preferred ? [{ billing_trigger: 'on_completion', ...preferred }] : []];
      }
      const srv = targetState.services.find((s) => s.id === Number(params[0]));
      return [srv ? [{ billing_trigger: 'on_completion', ...srv }] : []];
    }
    if (sql.includes('COALESCE(s.billing_trigger') && sql.includes('FROM service_orders so')) {
      const ord = targetState.service_orders.find((o) => o.id === Number(params[0]));
      if (!ord) return [[]];
      const srv = targetState.services.find((s) => s.id === ord.service_id) || {};
      const v = targetState.visits.find((x) => x.id === ord.visit_id) || {};
      return [[{
        ...ord,
        patient_id: v.patient_id,
        service_name: srv.name,
        service_type: srv.service_type,
        rhic_code: srv.rhic_code,
        srv_department_id: srv.department_id || null,
        billing_trigger: srv.billing_trigger || 'on_completion',
      }]];
    }
    if (sql.includes('FROM services s') && sql.includes('LEFT JOIN departments d ON d.id = s.department_id')) {
      return [targetState.services.map((s) => ({
        billing_trigger: s.billing_trigger || 'on_completion',
        unit: s.unit || 'service',
        is_active: s.is_active ?? 1,
        ...s,
        department_name: targetState.departments.find((d) => d.id === s.department_id)?.name || null,
      }))];
    }
    if (sql.startsWith('INSERT INTO services (')) {
      const id = targetState.services.reduce((m, s) => Math.max(m, s.id), 0) + 1;
      targetState.services.push({
        id,
        rhic_code: params[0],
        ichi_code: params[1],
        speciality: params[2],
        department_id: params[3],
        name: params[4],
        description: params[5],
        service_type: params[6],
        unit: params[7],
        billing_trigger: params[8],
        is_active: 1,
      });
      return [{ insertId: id }];
    }
    if (sql.includes('SELECT id FROM services WHERE rhic_code = ?')) {
      return [targetState.services.filter((s) => s.rhic_code === params[0])];
    }
    if (sql.includes('SELECT * FROM services WHERE id = ?')) {
      return [targetState.services.filter((s) => s.id === Number(params[0]))];
    }
    if (sql.startsWith('UPDATE services SET name = ?')) {
      const s = targetState.services.find((x) => x.id === Number(params[7]));
      if (s) Object.assign(s, { name: params[0], description: params[1], department_id: params[2], unit: params[3], billing_trigger: params[4], is_active: params[5] });
      return [{ affectedRows: s ? 1 : 0 }];
    }

    if (sql.includes('FROM service_prices sp INNER JOIN tariff_groups tg ON tg.id = sp.tariff_group_id')) {
      return [targetState.service_prices.map((sp) => {
        const tg = targetState.tariff_groups.find((g) => g.id === sp.tariff_group_id) || {};
        return {
          ...sp,
          tariff_group_code: tg.code || null,
          tariff_group_name: tg.name || null,
          currency: sp.currency || 'RWF',
          effective_from: sp.effective_from || null,
          effective_to: sp.effective_to || null,
          is_active: sp.is_active ?? 1,
        };
      })];
    }

    if (sql.includes('vq.department_id') && sql.includes('FROM visits v') && sql.includes('WHERE v.id = ? FOR UPDATE')) {
      const v = targetState.visits.find((x) => x.id === Number(params[0]));
      if (!v) return [[]];
      const p = targetState.patients.find((x) => x.id === v.patient_id) || {};
      const vq = targetState.visit_queues.find((q) => q.visit_id === v.id);
      return [[{
        ...v,
        id: v.id,
        patient_id: v.patient_id,
        status: v.status,
        payment_gate_enforced: targetState.enforcePaymentGates ? (v.payment_gate_enforced ?? 1) : 0,
        is_emergency_exception: v.is_emergency_exception ?? 0,
        tariff_level: v.tariff_level ?? 1,
        nationality_group: p.nationality_group || 'RWANDAN',
        patient_tariff_group_id: p.tariff_group_id || null,
        department_id: vq?.department_id || null,
      }]];
    }
    if (sql.includes('FROM services') && sql.includes('WHERE id = ? AND COALESCE(is_active, 1) = 1')) {
      const srv = targetState.services.find((s) => s.id === Number(params[0]) && (s.is_active ?? 1) === 1);
      if (!srv) return [[]];
      const p = targetState.service_prices.filter((x) => x.service_id === srv.id).sort((a, b) => Number(a.price_level1) - Number(b.price_level1))[0];
      return [[{ ...srv, unit_price: p ? Number(p.price_level1) : 0 }]];
    }

    // 6H-B Insurance catalog, plans, rules, dependants, visit snapshot & auto-invoice
    if (sql.includes('FROM insurance_plans ip') && sql.includes('INNER JOIN insurers ins')) {
      return [targetState.insurance_plans.map((p) => ({
        ...p,
        insurer_name: targetState.insurers.find((x) => x.id === p.insurer_id)?.name || null,
      }))];
    }
    if (sql.includes('SELECT id, insurer_id FROM insurance_plans WHERE id = ?') || sql.includes('SELECT id, plan_name FROM insurance_plans WHERE id = ?') || sql.includes('SELECT * FROM insurance_plans WHERE id = ?')) {
      return [targetState.insurance_plans.filter((p) => p.id === Number(params[0]))];
    }
    if (sql.includes('SELECT id FROM insurance_plans WHERE insurer_id = ? AND plan_code = ?')) {
      return [targetState.insurance_plans.filter((p) => p.insurer_id === Number(params[0]) && p.plan_code === params[1])];
    }
    if (sql.startsWith('INSERT INTO insurance_plans')) {
      const id = targetState.nextIds.insurance_plans++;
      targetState.insurance_plans.push({
        id,
        insurer_id: Number(params[0]),
        plan_code: params[1],
        plan_name: params[2],
        scheme_category: params[3],
        default_copay_percent: Number(params[4] || 0),
        annual_limit: params[5],
        per_visit_limit: params[6],
        deductible_amount: Number(params[7] || 0),
        requires_preauthorization: Number(params[8] || 0),
        preauth_threshold_amount: params[9],
        effective_from: params[10],
        effective_to: params[11],
        approval_status: 'approved',
        authoritative_source: params[12],
        version: 1,
        is_active: 1,
        created_by: params[13],
      });
      return [{ insertId: id }];
    }
    if (sql.includes('FROM insurance_coverage_rules r') && sql.includes('LEFT JOIN services s')) {
      return [targetState.insurance_coverage_rules.map((r) => ({
        ...r,
        service_name: r.service_id ? targetState.services.find((s) => s.id === r.service_id)?.name || null : null,
        drug_name: r.drug_id ? targetState.drugs.find((d) => d.id === r.drug_id)?.name || null : null,
      }))];
    }
    if (sql.includes('FROM insurance_coverage_rules') && sql.includes('WHERE plan_id = ?')) {
      return [targetState.insurance_coverage_rules.filter((r) => r.plan_id === Number(params[0]) && r.is_active === 1)];
    }
    if (sql.startsWith('INSERT INTO insurance_coverage_rules')) {
      const id = targetState.nextIds.insurance_coverage_rules++;
      targetState.insurance_coverage_rules.push({
        id,
        plan_id: Number(params[0]),
        rule_code: params[1],
        item_category: params[2],
        service_id: params[3] ? Number(params[3]) : null,
        drug_id: params[4] ? Number(params[4]) : null,
        is_excluded: Number(params[5] || 0),
        coverage_type: params[6] || 'percentage',
        coverage_percent: params[7],
        copay_percent: params[8],
        fixed_benefit_amount: params[9],
        negotiated_tariff: params[10],
        per_service_limit: params[11],
        requires_preauthorization: Number(params[12] || 0),
        effective_from: params[13],
        effective_to: params[14],
        priority: Number(params[15] || 100),
        is_active: 1,
        notes: params[16],
        created_by: params[17],
      });
      return [{ insertId: id }];
    }
    if (sql.includes('FROM patient_insurances pi') && sql.includes('LEFT JOIN insurance_plans ip ON ip.id = pi.plan_id') && sql.includes('WHERE pi.id = ?')) {
      const pi = targetState.patient_insurances.find((x) => x.id === Number(params[0]));
      if (!pi) return [[]];
      const ins = targetState.insurers.find((x) => x.id === pi.insurer_id) || {};
      const ip = pi.plan_id ? targetState.insurance_plans.find((x) => x.id === pi.plan_id) || {} : {};
      return [[{
        ...pi,
        insurer_name: ins.name,
        ins_name: ins.name,
        insurer_active: ins.is_active ?? 1,
        tariff_group_id: ins.tariff_group_id ?? 1,
        insurer_copay_percent: ins.copay_percent ?? 0,
        insurer_copay: ins.copay_percent ?? 0,
        ins_copay: ins.copay_percent ?? 0,
        requires_preauth_over_amount: ins.requires_preauth_over_amount ?? null,
        plan_name: ip.plan_name || null,
        plan_copay_percent: ip.default_copay_percent ?? null,
        plan_copay: ip.default_copay_percent ?? null,
        default_copay_percent: ip.default_copay_percent ?? null,
        plan_annual_limit: ip.annual_limit ?? null,
        annual_limit: ip.annual_limit ?? null,
        plan_visit_limit: ip.per_visit_limit ?? null,
        per_visit_limit: ip.per_visit_limit ?? null,
        plan_deductible: ip.deductible_amount ?? 0,
        deductible_amount: ip.deductible_amount ?? 0,
        plan_requires_preauth: ip.requires_preauthorization ?? 0,
        requires_preauthorization: ip.requires_preauthorization ?? 0,
        preauth_threshold_amount: ip.preauth_threshold_amount ?? null,
      }]];
    }
    if (sql.startsWith('INSERT INTO visit_insurance_snapshots')) {
      const vid = Number(params[0]);
      const idx = targetState.visit_insurance_snapshots.findIndex((s) => s.visit_id === vid);
      const snap = {
        id: idx >= 0 ? targetState.visit_insurance_snapshots[idx].id : targetState.nextIds.visit_insurance_snapshots++,
        visit_id: vid,
        patient_id: Number(params[1]),
        patient_insurance_id: Number(params[2]),
        insurer_id: Number(params[3]),
        insurer_name: params[4],
        plan_id: params[5] ? Number(params[5]) : null,
        plan_name: params[6],
        card_number: params[7],
        policy_number: params[8],
        principal_member_number: params[9],
        relationship_to_principal: params[10],
        dependant_number: params[11],
        eligibility_status: params[12],
        preauth_status: params[13],
        preauth_reference: params[14],
        copay_percent_snapshot: Number(params[15] || 0),
        annual_limit_snapshot: params[16],
        per_visit_limit_snapshot: params[17],
        deductible_snapshot: Number(params[18] || 0),
        coverage_rules_snapshot_json: params[19],
        verification_evidence_ref: params[20],
        verified_by: params[21],
        verified_at: params[22],
      };
      if (idx >= 0) targetState.visit_insurance_snapshots[idx] = snap;
      else targetState.visit_insurance_snapshots.push(snap);
      return [{ insertId: snap.id }];
    }
    if (sql.includes('FROM visit_insurance_snapshots WHERE visit_id = ?')) {
      return [targetState.visit_insurance_snapshots.filter((s) => s.visit_id === Number(params[0]))];
    }
    if (sql.includes("SELECT id FROM invoices WHERE visit_id = ? AND status NOT IN ('draft', 'cancelled')")) {
      return [targetState.invoices.filter((i) => i.visit_id === Number(params[0]) && !['draft', 'cancelled'].includes(i.status))];
    }
    if (sql.startsWith('UPDATE visits SET payer_type = ?, patient_insurance_id = ?')) {
      const v = targetState.visits.find((x) => x.id === Number(params[2]));
      if (v) {
        v.payer_type = params[0];
        v.patient_insurance_id = params[1] ? Number(params[1]) : null;
      }
      return [{ affectedRows: v ? 1 : 0 }];
    }
    if (sql.includes('SELECT id FROM billing_events WHERE visit_id = ?')) {
      return [targetState.billing_events.filter((e) => e.visit_id === Number(params[0]) && e.status === 'pending_invoice' && e.active_source_key)];
    }
    if (sql.includes('FROM billing_events be LEFT JOIN services s ON s.id = be.service_id WHERE be.id = ?')) {
      const ev = targetState.billing_events.find((e) => e.id === Number(params[0]));
      if (!ev) return [[]];
      const s = ev.service_id ? targetState.services.find((x) => x.id === ev.service_id) : null;
      return [[{ ...ev, service_type: s ? s.service_type : null }]];
    }
    if (sql.includes('SELECT be.*, s.service_type FROM billing_events be LEFT JOIN services s')) {
      return [targetState.billing_events
        .filter((e) => e.visit_id === Number(params[0]) && ['pending_tariff', 'pending_invoice'].includes(e.status))
        .map((e) => ({ ...e, service_type: e.service_id ? targetState.services.find((x) => x.id === e.service_id)?.service_type || null : null }))];
    }
    if (sql.includes('FROM visits v INNER JOIN patients p ON p.id = v.patient_id WHERE v.id = ?')) {
      const v = targetState.visits.find((x) => x.id === Number(params[0]));
      if (!v) return [[]];
      const p = targetState.patients.find((x) => x.id === v.patient_id) || {};
      return [[{ ...v, patient_no: p.patient_no, patient_name: p.full_name }]];
    }

    // 6H-C Shifts, Patient Deposits & Refund Updates
    if (sql.includes('FROM cashier_shifts WHERE cashier_id = ? AND status = \'open\'')) {
      return [targetState.cashier_shifts.filter((s) => s.cashier_id === Number(params[0]) && s.status === 'open').sort((a, b) => b.id - a.id).slice(0, 1)];
    }
    if (sql.includes('SELECT * FROM cashier_shifts WHERE id = ? FOR UPDATE')) {
      return [targetState.cashier_shifts.filter((s) => s.id === Number(params[0]))];
    }
    if (sql.includes("cash_resolution_status = 'under_investigation'")) {
      const cnt = targetState.payments.filter(
        (p) => Number(p.shift_id) === Number(params[0]) && p.cash_resolution_status === 'under_investigation'
      ).length;
      return [[{ cnt }]];
    }
    if (sql.startsWith('UPDATE cashier_shifts SET total_cash_in = ?, total_other_in = ?')) {
      const s = targetState.cashier_shifts.find((x) => x.id === Number(params[params.length - 1]));
      if (s) {
        s.total_cash_in = Number(params[0]);
        s.total_other_in = Number(params[1]);
        s.total_refunds = Number(params[2]);
        s.total_reversals = Number(params[3]);
        s.expected_cash_closing = Number(params[4]);
        if (params.length > 6) {
          s.total_pending_approval = Number(params[5]);
          s.total_approved = Number(params[6]);
          s.total_rejected = Number(params[7]);
          s.total_rejected_held = Number(params[8]);
          s.total_rejected_returned = Number(params[9]);
        }
      }
      return [{ affectedRows: s ? 1 : 0 }];
    }
    if (sql.includes('SELECT plan_id, preauth_reference FROM patient_insurances WHERE id = ?')) {
      const pi = targetState.patient_insurances.find((x) => x.id === Number(params[0]));
      return [pi ? [{ plan_id: pi.plan_id || null, preauth_reference: pi.preauth_reference || null }] : []];
    }
    if (sql.startsWith('INSERT INTO patient_deposits')) {
      const id = targetState.nextIds.patient_deposits++;
      targetState.patient_deposits.push({
        id,
        deposit_no: params[0],
        patient_id: Number(params[1]),
        visit_id: params[2] ? Number(params[2]) : null,
        admission_id: params[3] ? Number(params[3]) : null,
        amount: Number(params[4]),
        allocated_amount: 0,
        refunded_amount: 0,
        method: params[5],
        payment_reference: params[6],
        shift_id: params[7] ? Number(params[7]) : null,
        status: 'active',
        notes: params[8],
        received_by: Number(params[9]),
        received_at: new Date().toISOString(),
      });
      return [{ insertId: id }];
    }
    if (sql.includes('FROM patient_deposits pd INNER JOIN patients p ON p.id = pd.patient_id')) {
      let list = [...targetState.patient_deposits];
      let idx = 0;
      if (sql.includes('pd.patient_id = ?')) list = list.filter((d) => d.patient_id === Number(params[idx++]));
      if (sql.includes('pd.visit_id = ?')) list = list.filter((d) => d.visit_id === Number(params[idx++]));
      if (sql.includes('pd.status = ?')) list = list.filter((d) => d.status === params[idx++]);
      return [list.slice().sort((a, b) => b.id - a.id).map((d) => {
        const pt = targetState.patients.find((p) => p.id === d.patient_id) || {};
        return {
          ...d,
          patient_no: pt.patient_no || null,
          patient_name: pt.full_name || null,
          received_by_name: targetState.users.find((u) => u.id === d.received_by)?.full_name || null,
        };
      })];
    }
    if (sql.includes('SELECT * FROM patient_deposits WHERE id = ? FOR UPDATE')) {
      return [targetState.patient_deposits.filter((d) => d.id === Number(params[0]))];
    }
    if (sql.startsWith('UPDATE patient_deposits SET allocated_amount = ?, status = ? WHERE id = ?')) {
      const d = targetState.patient_deposits.find((x) => x.id === Number(params[2]));
      if (d) {
        d.allocated_amount = Number(params[0]);
        d.status = params[1];
      }
      return [{ affectedRows: d ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE invoices SET status = ?, deposit_applied = ? WHERE id = ?')) {
      const inv = targetState.invoices.find((x) => x.id === Number(params[2]));
      if (inv) {
        inv.status = params[0];
        inv.deposit_applied = Number(params[1]);
      }
      return [{ affectedRows: inv ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE invoices SET deposit_applied = GREATEST')) {
      const inv = targetState.invoices.find((x) => x.id === Number(params[1]));
      if (inv) inv.deposit_applied = Math.max(0, Number(inv.deposit_applied || 0) - Number(params[0]));
      return [{ affectedRows: inv ? 1 : 0 }];
    }

    if (sql.includes('SELECT id, full_name FROM patients WHERE id = ? LIMIT 1')) {
      return [targetState.patients.filter((p) => p.id === Number(params[0]))];
    }

    // Two-stage refund_requests + assertDirectorOfFinanceTx handlers
    if (sql.includes("r.name = 'director_of_finance'") && sql.includes("p.permission_code = 'finance.approve'")) {
      const hasActorFilter = sql.includes('WHERE u.id = ?');
      const dirRoles = targetState.roles.filter((r) => r.name === 'director_of_finance').map((r) => r.id);
      const approvePerm = targetState.permissions.find((p) => p.permission_code === 'finance.approve');
      const matches = targetState.users
        .filter((u) => Number(u.is_active) === 1 && (!hasActorFilter || Number(u.id) === Number(params[0])))
        .filter((u) => {
          const uRoles = targetState.user_roles.filter((ur) => ur.user_id === u.id && (ur.is_active === undefined || Number(ur.is_active) === 1));
          const hasDirRole = uRoles.some((ur) => dirRoles.includes(ur.role_id));
          if (!hasDirRole || !approvePerm) return false;
          return uRoles.some((ur) => targetState.role_permissions.some((rp) => rp.role_id === ur.role_id && rp.permission_id === approvePerm.id));
        })
        .map((u) => ({ id: u.id }));
      return [matches.slice(0, 1)];
    }
    if (sql.includes('SELECT COALESCE(SUM(requested_amount), 0) AS reserved_amount') && sql.includes('FROM refund_requests')) {
      const payId = Number(params[0]);
      const exclId = params.length > 1 ? Number(params[1]) : null;
      const sum = targetState.refund_requests
        .filter((r) => r.payment_id === payId && ['pending_approval', 'approved'].includes(r.status) && (!exclId || r.id !== exclId))
        .reduce((acc, r) => acc + Number(r.requested_amount || 0), 0);
      return [[{ reserved_amount: sum }]];
    }
    if (sql.includes('SELECT id, payment_id FROM refund_requests WHERE client_request_id = ?')) {
      return [targetState.refund_requests.filter((r) => r.client_request_id && r.client_request_id === params[0]).map((r) => ({ id: r.id, payment_id: r.payment_id }))];
    }
    if (sql.startsWith('INSERT INTO refund_requests')) {
      const id = targetState.nextIds.refund_requests++;
      targetState.refund_requests.push({
        id,
        request_no: params[0],
        payment_id: Number(params[1]),
        invoice_id: Number(params[2]),
        patient_id: Number(params[3]),
        facility_id: params[4] || null,
        requested_amount: Number(params[5]),
        refund_method: params[6],
        reason: params[7],
        supporting_info: params[8] || null,
        is_exceptional: Number(params[9] || 0),
        client_request_id: params[10] || null,
        status: 'pending_approval',
        requested_by: Number(params[11]),
        requested_at: new Date().toISOString(),
        reviewed_by: null,
        reviewed_at: null,
        review_notes: null,
        approved_by: null,
        approved_at: null,
        decision_reason: null,
        executed_by: null,
        executed_at: null,
        executed_payment_id: null,
        cancelled_by: null,
        cancelled_at: null,
        cancellation_reason: null,
      });
      return [{ insertId: id, affectedRows: 1 }];
    }
    if (sql.includes('FROM refund_requests WHERE id = ?')) {
      return [targetState.refund_requests.filter((r) => r.id === Number(params[0]))];
    }
    // MFA & Idle Session mock handlers
    if (sql.includes('FROM user_mfa_credentials WHERE user_id = ?')) {
      return [targetState.user_mfa_credentials.filter((c) => Number(c.user_id) === Number(params[0]))];
    }
    if (sql.startsWith('INSERT INTO user_mfa_credentials')) {
      const id = targetState.nextIds.user_mfa_credentials++;
      targetState.user_mfa_credentials.push({
        id,
        user_id: Number(params[0]),
        method: 'totp',
        secret_ciphertext: params[1],
        secret_iv: params[2],
        secret_auth_tag: params[3],
        key_version: 1,
        status: 'pending_enrollment',
        last_verified_step: null,
        enrolled_at: null,
      });
      return [{ insertId: id, affectedRows: 1 }];
    }
    if (sql.startsWith('UPDATE user_mfa_credentials') && sql.includes("status = 'pending_enrollment'")) {
      const c = targetState.user_mfa_credentials.find((x) => Number(x.user_id) === Number(params[3]));
      if (c) {
        c.secret_ciphertext = params[0];
        c.secret_iv = params[1];
        c.secret_auth_tag = params[2];
        c.status = 'pending_enrollment';
        c.last_verified_step = null;
        c.enrolled_at = null;
      }
      return [{ affectedRows: c ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE user_mfa_credentials') && sql.includes("status = 'enabled'")) {
      const c = targetState.user_mfa_credentials.find((x) => Number(x.user_id) === Number(params[1]));
      if (c) {
        c.status = 'enabled';
        c.last_verified_step = Number(params[0]);
        c.enrolled_at = new Date().toISOString();
      }
      return [{ affectedRows: c ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE user_mfa_credentials') && sql.includes('SET last_verified_step = ?')) {
      const c = targetState.user_mfa_credentials.find((x) => Number(x.user_id) === Number(params[1]));
      if (c) c.last_verified_step = Number(params[0]);
      return [{ affectedRows: c ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE user_mfa_credentials') && sql.includes("status = 'disabled'")) {
      const c = targetState.user_mfa_credentials.find((x) => Number(x.user_id) === Number(params[2]));
      if (c) {
        c.status = 'disabled';
        c.disabled_by = Number(params[0]);
        c.reset_reason = params[1];
        c.last_verified_step = null;
      }
      return [{ affectedRows: c ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE users SET mfa_enabled =')) {
      const val = sql.includes('mfa_enabled = 1') ? 1 : 0;
      const uid = Number(params[params.length - 1]);
      const u = targetState.users.find((x) => Number(x.id) === uid);
      if (u) {
        u.mfa_enabled = val;
        if (sql.includes('token_version = token_version + 1')) u.token_version = Number(u.token_version || 1) + 1;
      }
      return [{ affectedRows: u ? 1 : 0 }];
    }
    if (sql.startsWith('DELETE FROM user_mfa_recovery_codes')) {
      targetState.user_mfa_recovery_codes = targetState.user_mfa_recovery_codes.filter((r) => Number(r.user_id) !== Number(params[0]));
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('INSERT INTO user_mfa_recovery_codes')) {
      const id = targetState.nextIds.user_mfa_recovery_codes++;
      targetState.user_mfa_recovery_codes.push({ id, user_id: Number(params[0]), code_hash: params[1], used_at: null });
      return [{ insertId: id, affectedRows: 1 }];
    }
    if (sql.includes('FROM user_mfa_recovery_codes') && sql.includes('COUNT(*)')) {
      const cnt = targetState.user_mfa_recovery_codes.filter((r) => Number(r.user_id) === Number(params[0]) && !r.used_at).length;
      return [[{ remaining_recovery_codes: cnt }]];
    }
    if (sql.includes('FROM user_mfa_recovery_codes WHERE user_id = ? AND code_hash = ?')) {
      return [targetState.user_mfa_recovery_codes.filter((r) => Number(r.user_id) === Number(params[0]) && r.code_hash === params[1] && !r.used_at)];
    }
    if (sql.startsWith('UPDATE user_mfa_recovery_codes SET used_at = NOW()')) {
      const r = targetState.user_mfa_recovery_codes.find((x) => x.id === Number(params[1]) && !x.used_at);
      if (r) r.used_at = new Date().toISOString();
      return [{ affectedRows: r ? 1 : 0 }];
    }
    if (sql.startsWith('INSERT INTO mfa_challenges')) {
      const id = targetState.nextIds.mfa_challenges++;
      const ttl = Number(params[6] || 300);
      targetState.mfa_challenges.push({
        id,
        challenge_token: params[0],
        user_id: Number(params[1]),
        purpose: params[2],
        entity_table: params[3] || null,
        entity_id: params[4] !== null ? Number(params[4]) : null,
        intended_action: params[5] || null,
        status: 'pending',
        attempts: 0,
        expires_at: new Date(Date.now() + ttl * 1000).toISOString(),
      });
      return [{ insertId: id, affectedRows: 1 }];
    }
    if (sql.includes('FROM mfa_challenges WHERE challenge_token = ?')) {
      return [targetState.mfa_challenges.filter((c) => c.challenge_token === params[0]).map((c) => ({
        ...c,
        is_expired: new Date(c.expires_at).getTime() <= Date.now() ? 1 : 0,
      }))];
    }
    if (sql.startsWith('UPDATE mfa_challenges SET attempts =')) {
      const c = targetState.mfa_challenges.find((x) => x.id === Number(params[2]));
      if (c) { c.attempts = Number(params[0]); c.status = params[1]; }
      return [{ affectedRows: c ? 1 : 0 }];
    }
    if (sql.startsWith("UPDATE mfa_challenges SET status = 'expired'")) {
      const c = targetState.mfa_challenges.find((x) => x.id === Number(params[0]));
      if (c) c.status = 'expired';
      return [{ affectedRows: c ? 1 : 0 }];
    }
    if (sql.startsWith("UPDATE mfa_challenges SET status = 'consumed'")) {
      const c = targetState.mfa_challenges.find((x) => x.id === Number(params[0]));
      if (c) c.status = 'consumed';
      return [{ affectedRows: c ? 1 : 0 }];
    }
    if (sql.startsWith('INSERT INTO user_sessions')) {
      const idleMins = Number(params[2] || 30);
      targetState.user_sessions.push({
        jti: params[0],
        user_id: Number(params[1]),
        status: 'active',
        idle_expires_at: new Date(Date.now() + idleMins * 60000).toISOString(),
        absolute_expires_at: new Date(Date.now() + 8 * 3600000).toISOString(),
      });
      return [{ affectedRows: 1 }];
    }
    if (sql.includes('FROM user_sessions') && sql.includes('WHERE jti = ?')) {
      return [targetState.user_sessions.filter((s) => s.jti === params[0]).map((s) => ({
        ...s,
        is_idle_expired: new Date(s.idle_expires_at).getTime() <= Date.now() ? 1 : 0,
        is_abs_expired: new Date(s.absolute_expires_at).getTime() <= Date.now() ? 1 : 0,
      }))];
    }
    if (sql.startsWith('UPDATE user_sessions') && sql.includes('SET last_activity_at = NOW()')) {
      const s = targetState.user_sessions.find((x) => x.jti === params[1] && x.status === 'active');
      if (s) s.idle_expires_at = new Date(Date.now() + Number(params[0] || 30) * 60000).toISOString();
      return [{ affectedRows: s ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE user_sessions')) {
      const key = params[0];
      targetState.user_sessions.forEach((s) => {
        if (s.jti === key || Number(s.user_id) === Number(key)) {
          s.status = sql.includes('expired_idle') ? 'expired_idle' : 'revoked';
        }
      });
      return [{ affectedRows: 1 }];
    }

    if (sql.includes('FROM refund_requests rr') && sql.includes('WHERE rr.id = ?')) {
      const r = targetState.refund_requests.find((x) => x.id === Number(params[0]));
      if (!r) return [[]];
      const pay = targetState.payments.find((p) => p.id === r.payment_id) || {};
      const inv = targetState.invoices.find((i) => i.id === r.invoice_id) || {};
      const pat = targetState.patients.find((pt) => pt.id === r.patient_id) || {};
      const reqU = targetState.users.find((u) => u.id === r.requested_by) || {};
      const revU = targetState.users.find((u) => u.id === r.reviewed_by) || {};
      const appU = targetState.users.find((u) => u.id === r.approved_by) || {};
      const exeU = targetState.users.find((u) => u.id === r.executed_by) || {};
      const ep = targetState.payments.find((p) => p.id === r.executed_payment_id) || {};
      return [[{
        ...r,
        payment_receipt_no: pay.receipt_no || null,
        payment_amount: pay.amount,
        payment_method: pay.method || null,
        payment_status: pay.status || null,
        invoice_no: inv.invoice_no || null,
        patient_no: pat.patient_no || null,
        patient_name: pat.full_name || null,
        requester_name: reqU.full_name || null,
        reviewer_name: revU.full_name || null,
        approver_name: appU.full_name || null,
        executor_name: exeU.full_name || null,
        executed_receipt_no: ep.receipt_no || null,
      }]];
    }
    if (sql.startsWith('UPDATE refund_requests') && sql.includes("status = 'approved'")) {
      const r = targetState.refund_requests.find((x) => x.id === Number(params[3]));
      if (r) {
        r.status = 'approved';
        r.is_exceptional = Number(params[0]);
        r.approved_by = Number(params[1]);
        r.approved_at = new Date().toISOString();
        r.decision_reason = params[2];
      }
      return [{ affectedRows: r ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE refund_requests') && sql.includes("status = 'executed'")) {
      const r = targetState.refund_requests.find((x) => x.id === Number(params[2]));
      if (r) {
        r.status = 'executed';
        r.executed_by = Number(params[0]);
        r.executed_at = new Date().toISOString();
        r.executed_payment_id = Number(params[1]);
      }
      return [{ affectedRows: r ? 1 : 0 }];
    }
    if (sql.includes('SELECT id, patient_id FROM visits WHERE id = ?') || sql.includes('SELECT id, patient_id, status FROM visits WHERE id = ? FOR UPDATE')) {
      return [targetState.visits.filter((v) => v.id === Number(params[0]))];
    }

    // 6H-D Cashier Shifts, Inpatient Wards/Beds/Admissions & Extended Reconciliation
    if (sql.includes("SELECT id, shift_no FROM cashier_shifts WHERE cashier_id = ? AND status = 'open'")) {
      return [targetState.cashier_shifts.filter((s) => s.cashier_id === Number(params[0]) && s.status === 'open').slice(0, 1)];
    }
    if (sql.startsWith('INSERT INTO cashier_shifts')) {
      const id = targetState.nextIds.cashier_shifts++;
      targetState.cashier_shifts.push({
        id,
        shift_no: params[0],
        cashier_id: Number(params[1]),
        facility_id: null,
        opening_balance: Number(params[2]),
        total_cash_in: 0,
        total_other_in: 0,
        total_refunds: 0,
        total_reversals: 0,
        expected_cash_closing: Number(params[3]),
        actual_cash_closing: null,
        variance_amount: null,
        status: 'open',
        opened_at: new Date().toISOString(),
        closed_at: null,
        closed_by: null,
        reviewed_by: null,
        reviewed_at: null,
        review_notes: null,
      });
      return [{ insertId: id }];
    }
    if (sql.includes('FROM cashier_shifts cs LEFT JOIN users uc')) {
      let list = [...targetState.cashier_shifts];
      let idx = 0;
      if (sql.includes('cs.cashier_id = ?')) list = list.filter((s) => s.cashier_id === Number(params[idx++]));
      if (sql.includes('cs.status = ?')) list = list.filter((s) => s.status === params[idx++]);
      return [list.slice().sort((a, b) => b.id - a.id).map((s) => ({
        ...s,
        cashier_name: targetState.users.find((u) => u.id === s.cashier_id)?.full_name || null,
        closed_by_name: s.closed_by ? targetState.users.find((u) => u.id === s.closed_by)?.full_name || null : null,
        reviewed_by_name: s.reviewed_by ? targetState.users.find((u) => u.id === s.reviewed_by)?.full_name || null : null,
      }))];
    }
    if (sql.startsWith("UPDATE cashier_shifts SET status = 'closed'")) {
      const s = targetState.cashier_shifts.find((x) => x.id === Number(params[4]));
      if (s) {
        s.status = 'closed';
        s.actual_cash_closing = Number(params[0]);
        s.variance_amount = Number(params[1]);
        s.closed_at = new Date().toISOString();
        s.closed_by = Number(params[2]);
        if (params[3] !== null && params[3] !== undefined) s.review_notes = params[3];
      }
      return [{ affectedRows: s ? 1 : 0 }];
    }
    if (sql.startsWith("UPDATE cashier_shifts SET status = 'reviewed'")) {
      const s = targetState.cashier_shifts.find((x) => x.id === Number(params[params.length - 1]));
      if (s) {
        s.status = 'reviewed';
        s.reviewed_by = Number(params[0]);
        s.reviewed_at = new Date().toISOString();
        if (params[1] !== null && params[1] !== undefined) s.review_notes = params[1];
      }
      return [{ affectedRows: s ? 1 : 0 }];
    }
    if (sql.includes('FROM wards w LEFT JOIN departments d')) {
      return [targetState.wards.map((w) => ({
        ...w,
        department_name: w.department_id ? targetState.departments.find((d) => d.id === w.department_id)?.name || null : null,
      }))];
    }
    if (sql.includes('FROM beds b LEFT JOIN admissions a')) {
      return [targetState.beds.map((b) => {
        const adm = targetState.admissions.find((a) => a.bed_id === b.id && a.status === 'admitted');
        const pt = adm ? targetState.patients.find((p) => p.id === adm.patient_id) : null;
        return {
          ...b,
          active_admission_id: adm ? adm.id : null,
          patient_id: adm ? adm.patient_id : null,
          patient_name: pt ? pt.full_name : null,
        };
      })];
    }
    if (sql.startsWith('INSERT INTO wards')) {
      const id = targetState.nextIds.wards++;
      targetState.wards.push({ id, ward_name: params[0], ward_type: params[1], department_id: params[2], is_active: 1, facility_id: null });
      return [{ insertId: id }];
    }
    if (sql.includes('SELECT id, ward_name FROM wards WHERE id = ?')) {
      return [targetState.wards.filter((w) => w.id === Number(params[0]))];
    }
    if (sql.includes('SELECT id FROM beds WHERE ward_id = ? AND bed_number = ?')) {
      return [targetState.beds.filter((b) => b.ward_id === Number(params[0]) && b.bed_number === params[1])];
    }
    if (sql.startsWith('INSERT INTO beds')) {
      const id = targetState.nextIds.beds++;
      targetState.beds.push({ id, ward_id: Number(params[0]), bed_number: params[1], status: 'available', facility_id: null });
      return [{ insertId: id }];
    }
    if (sql.includes('FROM beds WHERE id = ? FOR UPDATE')) {
      return [targetState.beds.filter((b) => b.id === Number(params[0]))];
    }
    if (sql.startsWith("UPDATE beds SET status = 'occupied'") || sql.startsWith("UPDATE beds SET status = 'available'")) {
      const b = targetState.beds.find((x) => x.id === Number(params[0]));
      if (b) b.status = sql.includes("'occupied'") ? 'occupied' : 'available';
      return [{ affectedRows: b ? 1 : 0 }];
    }
    if (sql.includes("SELECT id FROM admissions WHERE visit_id = ? AND status = 'admitted'")) {
      return [targetState.admissions.filter((a) => a.visit_id === Number(params[0]) && a.status === 'admitted')];
    }
    if (sql.startsWith('INSERT INTO admissions')) {
      const id = targetState.nextIds.admissions++;
      const hasAdmittingDoc = sql.includes('admitting_doctor_id');
      targetState.admissions.push({
        id,
        patient_id: Number(params[0]),
        visit_id: Number(params[1]),
        admitting_doctor_id: hasAdmittingDoc ? Number(params[2]) : null,
        bed_id: Number(hasAdmittingDoc ? params[3] : params[2]),
        daily_bed_rate: Number(hasAdmittingDoc ? params[4] : params[3]),
        admission_reason: hasAdmittingDoc ? params[5] : null,
        admission_diagnosis: hasAdmittingDoc ? params[6] : null,
        admission_notes: hasAdmittingDoc ? params[7] : null,
        status: 'admitted',
        admitted_at: new Date().toISOString(),
        discharged_at: null,
        discharge_financial_status: 'pending',
        facility_id: null,
      });
      return [{ insertId: id }];
    }
    if (sql.includes('FROM admissions a LEFT JOIN visits v') || sql.includes('FROM admissions a JOIN patients p ON p.id = a.patient_id JOIN visits v')) {
      let list = [...targetState.admissions];
      let idx = 0;
      if (sql.includes('a.visit_id = ?')) list = list.filter((a) => a.visit_id === Number(params[idx++]));
      if (sql.includes('a.patient_id = ?')) list = list.filter((a) => a.patient_id === Number(params[idx++]));
      if (sql.includes('a.status = ?')) list = list.filter((a) => a.status === params[idx++]);
      return [list.slice().sort((a, b) => b.id - a.id).map((a) => {
        const v = targetState.visits.find((x) => x.id === a.visit_id) || {};
        const p = targetState.patients.find((x) => x.id === a.patient_id) || {};
        const b = targetState.beds.find((x) => x.id === a.bed_id) || {};
        const w = b.ward_id ? targetState.wards.find((x) => x.id === b.ward_id) || {} : {};
        return {
          ...a,
          visit_no: v.visit_no || null,
          patient_no: p.patient_no || null,
          patient_name: p.full_name || null,
          bed_number: b.bed_number || null,
          ward_name: w.ward_name || null,
          department_id: w.department_id || null,
        };
      })];
    }
    if (sql.includes('SELECT a.*, b.bed_number, w.ward_name, w.department_id FROM admissions a')) {
      const a = targetState.admissions.find((x) => x.id === Number(params[0]));
      if (!a) return [[]];
      const b = targetState.beds.find((x) => x.id === a.bed_id) || {};
      const w = b.ward_id ? targetState.wards.find((x) => x.id === b.ward_id) || {} : {};
      return [[{ ...a, bed_number: b.bed_number || null, ward_name: w.ward_name || null, department_id: w.department_id || null }]];
    }
    if (sql.includes('SELECT * FROM admissions WHERE id = ? FOR UPDATE')) {
      return [targetState.admissions.filter((a) => a.id === Number(params[0]))];
    }
    if (sql.includes("SELECT COUNT(*) AS cnt FROM billing_events WHERE visit_id = ? AND status IN ('pending_tariff', 'pending_invoice')")) {
      return [[{ cnt: targetState.billing_events.filter((e) => e.visit_id === Number(params[0]) && ['pending_tariff', 'pending_invoice'].includes(e.status)).length }]];
    }
    if (sql.includes("SELECT COUNT(*) AS cnt FROM invoices WHERE visit_id = ? AND status IN ('issued', 'pending', 'partial', 'draft')")) {
      return [[{ cnt: targetState.invoices.filter((i) => i.visit_id === Number(params[0]) && ['issued', 'pending', 'partial', 'draft'].includes(i.status)).length }]];
    }
    if (sql.startsWith('UPDATE invoices SET billing_clearance_exception = 1')) {
      targetState.invoices
        .filter((i) => i.visit_id === Number(params[2]) && ['issued', 'pending', 'partial'].includes(i.status))
        .forEach((i) => {
          i.billing_clearance_exception = 1;
          i.clearance_exception_reason = params[0];
          i.clearance_approved_by = Number(params[1]);
        });
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith("UPDATE admissions SET status = 'discharged'")) {
      const a = targetState.admissions.find((x) => x.id === Number(params[1]));
      if (a) {
        a.status = 'discharged';
        a.discharged_at = new Date().toISOString();
        a.discharge_financial_status = params[0];
      }
      return [{ affectedRows: a ? 1 : 0 }];
    }
    if (sql.startsWith("UPDATE admissions SET discharge_financial_status = 'exception_approved'")) {
      const a = targetState.admissions.find((x) => x.id === Number(params[0]));
      if (a) a.discharge_financial_status = 'exception_approved';
      return [{ affectedRows: a ? 1 : 0 }];
    }
    if (sql.includes('DATEDIFF(CURDATE()')) {
      return [targetState.insurance_claims.filter((c) => !['settled', 'cancelled'].includes(c.status)).map((c) => {
        const ins = targetState.insurers.find((x) => x.id === c.insurer_id) || {};
        return { ...c, insurer_name: ins.name || 'Insurer', scheme_type: ins.scheme_type || 'other', age_days: 5 };
      })];
    }
    if (sql.includes('FROM billing_events be LEFT JOIN departments d')) {
      const map = new Map();
      for (const e of targetState.billing_events.filter((x) => ['pending_invoice', 'invoiced'].includes(x.status))) {
        const name = e.department_id ? targetState.departments.find((d) => d.id === e.department_id)?.name || 'General' : 'Unassigned / General';
        if (!map.has(name)) map.set(name, { department_name: name, event_count: 0, billed_gross: 0 });
        const row = map.get(name);
        row.event_count += 1;
        row.billed_gross += Number(e.gross_amount || 0);
      }
      return [Array.from(map.values())];
    }
    if (sql.includes('FROM cashier_shifts GROUP BY status')) {
      const map = new Map();
      for (const s of targetState.cashier_shifts) {
        if (!map.has(s.status)) map.set(s.status, { status: s.status, shift_count: 0, total_expected_cash: 0, total_actual_cash: 0, total_variance: 0 });
        const row = map.get(s.status);
        row.shift_count += 1;
        row.total_expected_cash += Number(s.expected_cash_closing || 0);
        row.total_actual_cash += Number(s.actual_cash_closing || 0);
        row.total_variance += Number(s.variance_amount || 0);
      }
      return [Array.from(map.values())];
    }
    if (sql.includes('DATE(p.paid_at) AS period_date')) {
      return [[{ period_date: new Date().toISOString().slice(0, 10), tx_count: targetState.payments.filter((p) => p.status === 'recorded').length, net_collected: targetState.payments.filter((p) => p.status === 'recorded').reduce((s, p) => s + (p.payment_direction === 'outflow' ? -Number(p.amount) : Number(p.amount)), 0) }]];
    }
    if (sql.includes("FROM admissions a LEFT JOIN patients p ON p.id = a.patient_id WHERE a.status = 'discharged'")) {
      return [targetState.admissions
        .filter((a) => a.status === 'discharged' && ['pending', 'exception_approved'].includes(a.discharge_financial_status))
        .map((a) => {
          const p = targetState.patients.find((x) => x.id === a.patient_id) || {};
          return { admission_id: a.id, visit_id: a.visit_id, discharge_financial_status: a.discharge_financial_status, patient_no: p.patient_no || null, patient_name: p.full_name || null };
        })];
    }

    if (sql.includes('SELECT visit_id FROM invoices WHERE id = ? LIMIT 1')) {
      const inv = targetState.invoices.find((i) => i.id === Number(params[0]));
      return [inv ? [{ visit_id: inv.visit_id }] : []];
    }
    if (sql.includes('SELECT tariff_group_id, nationality_group FROM patients')) {
      return [[{ tariff_group_id: 2, nationality_group: 'RWANDAN' }]];
    }
    if (sql.includes('p.nationality_group, p.tariff_group_id AS patient_tariff_group_id') && sql.includes('FROM visits v') && !sql.includes('FOR UPDATE')) {
      const v = targetState.visits.find((x) => x.id === Number(params[0]));
      if (!v) return [[]];
      const p = targetState.patients.find((x) => x.id === v.patient_id) || {};
      return [[{
        ...v,
        payment_gate_enforced: targetState.enforcePaymentGates ? (v.payment_gate_enforced ?? 1) : 0,
        is_emergency_exception: v.is_emergency_exception ?? 0,
        tariff_level: v.tariff_level ?? 1,
        nationality_group: p.nationality_group || 'RWANDAN',
        patient_tariff_group_id: p.tariff_group_id || null,
      }]];
    }
    if (sql.includes('SELECT tariff_group_id, price_level1, price_level2, price_level3 FROM service_prices')) {
      const srvId = Number(params[0]);
      const tgId = Number(params[3]);
      const sps = targetState.service_prices.filter((sp) => sp.service_id === srvId && (sp.is_active ?? 1) === 1);
      const exact = sps.find((sp) => sp.tariff_group_id === tgId);
      const g1 = sps.find((sp) => sp.tariff_group_id === 1);
      const picked = exact || g1 || sps[0];
      return [picked ? [picked] : []];
    }
    if (sql.includes("AND source_type = 'registration'") && sql.includes('FROM billing_events')) {
      const vid = Number(params[0]);
      return [
        (targetState.billing_events || []).filter(
          (ev) => ev.visit_id === vid && ev.source_type === 'registration' && !['cancelled', 'reversed', 'credited'].includes(ev.status) && Number(ev.unit_price) > 0
        ).slice(0, 1),
      ];
    }
    if (sql.includes('SELECT ii.id AS invoice_item_id, ii.invoice_id, ii.quantity') && sql.includes('FROM invoice_items ii JOIN invoices i')) {
      const vid = Number(params[0]);
      const rows = targetState.invoice_items
        .map((ii) => {
          const inv = targetState.invoices.find((i) => i.id === ii.invoice_id);
          return inv ? { ii, inv } : null;
        })
        .filter(({ ii, inv } = {}) => {
          if (!inv || inv.visit_id !== vid || ['draft', 'cancelled', 'refunded'].includes(inv.status)) return false;
          if (sql.includes('ii.service_order_id = ? OR ii.active_bill_key = ?')) {
            return Number(ii.service_order_id) === Number(params[1]) || ii.active_bill_key === params[2];
          }
          if (sql.includes('ii.prescription_id = ? OR ii.active_bill_key = ?')) {
            return Number(ii.prescription_id) === Number(params[1]) || ii.active_bill_key === params[2];
          }
          if (sql.includes('ii.active_bill_key = ? OR ii.billing_event_id = ?')) {
            return ii.active_bill_key === params[1] || Number(ii.billing_event_id) === Number(params[2]);
          }
          if (sql.includes('ii.service_order_id = ? OR ii.active_bill_key IN (?, ?)')) {
            return Number(ii.service_order_id) === Number(params[1]) || [params[2], params[3]].includes(ii.active_bill_key) ||
              (ii.item_type === 'consultation' && (Number(ii.service_id) === Number(params[4]) || Boolean(ii.consultation_id)));
          }
          if (sql.includes('ii.active_bill_key = ? OR (ii.item_type = \'consultation\'')) {
            return ii.active_bill_key === params[1] ||
              (ii.item_type === 'consultation' && (Number(ii.service_id) === Number(params[2]) || Boolean(ii.consultation_id)));
          }
          return false;
        })
        .map(({ ii, inv }) => ({
          invoice_item_id: ii.id,
          invoice_id: inv.id,
          quantity: ii.quantity || 1,
          unit_price: ii.unit_price,
          line_total: ii.line_total,
          insurance_share: ii.insurance_share ?? 0,
          patient_share: ii.patient_share ?? ii.line_total,
          active_bill_key: ii.active_bill_key || null,
          invoice_no: inv.invoice_no,
          invoice_status: inv.status,
          total_amount: inv.total_amount,
          patient_amount: inv.patient_amount,
          insurance_amount: inv.insurance_amount,
        }));
      return [rows];
    }
    if (sql.includes('AS pat_paid FROM payments WHERE invoice_id IN') && sql.includes('GROUP BY invoice_id')) {
      const ids = params.map(Number);
      const map = new Map();
      for (const p of targetState.payments) {
        if (!ids.includes(Number(p.invoice_id))) continue;
        if ((p.status || 'recorded') !== 'recorded') continue;
        if ((p.approval_status || 'approved') !== 'approved') continue;
        if (p.method === 'insurance' || p.payment_type === 'insurance') continue;
        const dir = p.payment_direction === 'outflow' ? -1 : 1;
        map.set(Number(p.invoice_id), (map.get(Number(p.invoice_id)) || 0) + dir * Number(p.amount || 0));
      }
      return [[...map.entries()].map(([invoice_id, pat_paid]) => ({ invoice_id, pat_paid }))];
    }
    if (sql.includes('AS pend_cnt FROM payments p LEFT JOIN invoice_item_payment_allocations')) {
      const invIds = params.slice(0, params.length / 2).map(Number);
      const pendCnt = targetState.payments.filter(
        (p) =>
          invIds.includes(Number(p.invoice_id)) &&
          (p.status || 'recorded') === 'recorded' &&
          p.approval_status === 'pending_approval' &&
          p.method !== 'insurance' &&
          p.payment_type !== 'insurance'
      ).length;
      return [[{ pend_cnt: pendCnt }]];
    }
    if (sql.includes('dr.unit_price AS catalog_unit_price FROM prescriptions pr INNER JOIN drugs dr')) {
      const rx = targetState.prescriptions.find((x) => x.id === Number(params[0]));
      if (!rx) return [[]];
      const dr = targetState.drugs.find((d) => d.id === rx.drug_id) || {};
      return [[{ ...rx, drug_name: dr.name, drug_unit: dr.unit, catalog_unit_price: dr.unit_price || 0 }]];
    }
    if (sql.includes('SELECT COALESCE(SUM(ii.quantity), 0) AS billed_qty, COUNT(*) AS cnt FROM invoice_items ii')) {
      const vid = Number(params[0]);
      const rxId = Number(params[1]);
      const matched = targetState.invoice_items.filter((ii) => {
        const inv = targetState.invoices.find((i) => i.id === ii.invoice_id);
        return inv && inv.visit_id === vid && !['cancelled', 'refunded'].includes(inv.status) && Number(ii.prescription_id) === rxId;
      });
      const billedQty = matched.reduce((s, ii) => s + Number(ii.quantity || 1), 0);
      return [[{ billed_qty: billedQty, cnt: matched.length }]];
    }
    if (sql.includes('SELECT v.id AS visit_id, v.service_id') && sql.includes('FROM visits v INNER JOIN services s ON s.id = v.service_id')) {
      const tgId = Number(params[0]);
      const vid = Number(params[1]);
      const v = targetState.visits.find((x) => x.id === vid);
      if (!v || !v.service_id) return [[]];
      const s = targetState.services.find((x) => x.id === Number(v.service_id));
      if (!s) return [[]];
      const sp1 = targetState.service_prices.find((sp) => sp.service_id === s.id && sp.tariff_group_id === tgId);
      const sp2 = targetState.service_prices.find((sp) => sp.service_id === s.id && sp.tariff_group_id === 1);
      const sp = sp1 || sp2 || {};
      return [[{
        visit_id: v.id,
        service_id: s.id,
        service_name: s.name,
        service_type: s.service_type,
        rhic_code: s.rhic_code,
        price_level1: Number(sp.price_level1 || 0),
        price_level2: Number(sp.price_level2 || sp.price_level1 || 0),
        price_level3: Number(sp.price_level3 || sp.price_level2 || sp.price_level1 || 0),
      }]];
    }
    if (sql.includes('SELECT so.*, s.name AS service_name, s.rhic_code, s.service_type, s.department_id') && sql.includes('FROM service_orders so')) {
      const so = targetState.service_orders.find((x) => x.id === Number(params[0]));
      if (!so) return [[]];
      const s = targetState.services.find((x) => x.id === so.service_id) || {};
      const v = targetState.visits.find((x) => x.id === so.visit_id) || {};
      const vq = targetState.visit_queues.find((q) => q.visit_id === so.visit_id);
      return [[{
        ...so,
        service_name: s.name,
        rhic_code: s.rhic_code,
        service_type: s.service_type,
        department_id: s.department_id || null,
        patient_id: v.patient_id,
        visit_status: v.status,
        visit_department_id: vq?.department_id || null,
      }]];
    }
    if (sql.startsWith("UPDATE service_orders SET status = 'done', workflow_stage = 'released'")) {
      const so = targetState.service_orders.find((x) => x.id === Number(params[3]));
      if (so) {
        so.status = 'done';
        so.workflow_stage = 'released';
        so.result_text = params[0] || so.result_text || params[1];
        so.result_by = params[2];
        so.result_at = new Date().toISOString();
      }
      return [{ affectedRows: so ? 1 : 0 }];
    }
    if (sql.includes('SELECT id FROM service_orders WHERE visit_id = ? AND service_id = ? AND status IN')) {
      const matched = targetState.service_orders.filter(
        (so) => so.visit_id === Number(params[0]) && so.service_id === Number(params[1]) && ['ordered', 'in_progress'].includes(so.status)
      );
      return [matched.slice(0, 1).map((so) => ({ id: so.id }))];
    }
    if (sql.startsWith("UPDATE service_orders SET payment_gate_status = 'emergency_exception'")) {
      const so = targetState.service_orders.find((x) => x.id === Number(params[2]));
      if (so) {
        so.payment_gate_status = 'emergency_exception';
        so.gate_cleared_by = params[0];
        so.gate_cleared_at = new Date().toISOString();
        so.gate_notes = params[1];
      }
      return [{ affectedRows: so ? 1 : 0 }];
    }
    if (sql.startsWith("UPDATE prescriptions SET payment_gate_status = 'emergency_exception'")) {
      const rx = targetState.prescriptions.find((x) => x.id === Number(params[2]));
      if (rx) {
        rx.payment_gate_status = 'emergency_exception';
        rx.gate_cleared_by = params[0];
        rx.gate_cleared_at = new Date().toISOString();
        rx.gate_notes = params[1];
      }
      return [{ affectedRows: rx ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE visits SET is_emergency_exception = 1')) {
      const v = targetState.visits.find((x) => x.id === Number(params[2]));
      if (v) {
        v.is_emergency_exception = 1;
        v.emergency_authorized_by = params[0];
        v.emergency_authorized_at = new Date().toISOString();
        v.emergency_reason = params[1];
      }
      return [{ affectedRows: v ? 1 : 0 }];
    }
    if (sql.includes('SELECT id, visit_id, service_id FROM service_orders WHERE id = ? AND visit_id = ? FOR UPDATE')) {
      const so = targetState.service_orders.find((x) => x.id === Number(params[0]) && x.visit_id === Number(params[1]));
      return [so ? [so] : []];
    }
    if (sql.includes('SELECT id, visit_id, drug_id FROM prescriptions WHERE id = ? AND visit_id = ? FOR UPDATE')) {
      const rx = targetState.prescriptions.find((x) => x.id === Number(params[0]) && x.visit_id === Number(params[1]));
      return [rx ? [rx] : []];
    }
    if (sql.includes('u_em.full_name AS emergency_authorized_by_name') && sql.includes('FROM visits v JOIN patients p')) {
      const v = targetState.visits.find((x) => x.id === Number(params[0]));
      if (!v) return [[]];
      const p = targetState.patients.find((x) => x.id === v.patient_id) || {};
      const tg = targetState.tariff_groups.find((g) => g.id === p.tariff_group_id) || {};
      const u = v.emergency_authorized_by ? targetState.users.find((x) => x.id === v.emergency_authorized_by) : null;
      return [[{
        ...v,
        payment_gate_enforced: targetState.enforcePaymentGates ? (v.payment_gate_enforced ?? 1) : 0,
        is_emergency_exception: v.is_emergency_exception ?? 0,
        emergency_authorized_by_name: u ? u.full_name : null,
        patient_name: p.full_name,
        patient_no: p.patient_no,
        nationality_group: p.nationality_group || 'RWANDAN',
        tariff_group_id: p.tariff_group_id || null,
        tariff_group_name: tg.name || null,
      }]];
    }
    if (sql.includes('so.payment_gate_status, so.gate_cleared_at, so.gate_notes') && sql.includes('FROM service_orders so JOIN services s')) {
      const vid = Number(params[0]);
      return [
        targetState.service_orders
          .filter((so) => so.visit_id === vid)
          .map((so) => {
            const s = targetState.services.find((x) => x.id === so.service_id) || {};
            return { ...so, service_name: s.name, service_type: s.service_type, payment_gate_status: so.payment_gate_status || 'awaiting_payment' };
          }),
      ];
    }
    if (sql.includes('rx.payment_gate_status, rx.gate_cleared_at, rx.gate_notes') && sql.includes('FROM prescriptions rx JOIN drugs d')) {
      const vid = Number(params[0]);
      return [
        targetState.prescriptions
          .filter((rx) => rx.visit_id === vid)
          .map((rx) => {
            const d = targetState.drugs.find((x) => x.id === rx.drug_id) || {};
            return { ...rx, drug_name: d.name, payment_gate_status: rx.payment_gate_status || 'awaiting_payment' };
          }),
      ];
    }
    if (sql.includes('o.payment_gate_status, o.gate_notes') && sql.includes('FROM service_orders o')) {
      const so = targetState.service_orders.find((x) => x.id === Number(params[0]));
      if (!so) return [[]];
      const s = targetState.services.find((x) => x.id === so.service_id) || {};
      return [[{ ...so, payment_gate_status: so.payment_gate_status || 'awaiting_payment', gate_notes: so.gate_notes || null, service_name: s.name, service_type: s.service_type }]];
    }
    if (sql.includes('rx.payment_gate_status, rx.gate_notes') && sql.includes('FROM prescriptions rx')) {
      const rx = targetState.prescriptions.find((x) => x.id === Number(params[0]));
      if (!rx) return [[]];
      const dr = targetState.drugs.find((d) => d.id === rx.drug_id) || {};
      return [[{ ...rx, payment_gate_status: rx.payment_gate_status || 'awaiting_payment', gate_notes: rx.gate_notes || null, drug_name: dr.name }]];
    }
    if (sql.includes("AND s.service_type = 'consultation'") && sql.includes('FROM service_orders so JOIN services s')) {
      const vid = Number(params[0]);
      const matches = targetState.service_orders
        .filter((so) => so.visit_id === vid && !['cancelled', 'not_performed'].includes(so.status))
        .map((so) => ({ ...so, s: targetState.services.find((x) => x.id === so.service_id) }))
        .filter((x) => x.s && x.s.service_type === 'consultation')
        .map((x) => ({ ...x, payment_gate_status: x.payment_gate_status || 'awaiting_payment', gate_notes: x.gate_notes || null, service_name: x.s.name, service_type: x.s.service_type }));
      return [matches.slice(0, 1)];
    }
    if (sql.includes('SELECT id, name, service_type FROM services WHERE id = ?')) {
      const s = targetState.services.find((x) => x.id === Number(params[0]) && (x.is_active ?? 1) === 1);
      return [s ? [s] : []];
    }
    if (sql.includes('SELECT id, payment_gate_status FROM service_orders WHERE visit_id = ?')) {
      const vid = Number(params[0]);
      return [
        targetState.service_orders
          .filter((so) => so.visit_id === vid && !['done', 'cancelled', 'not_performed'].includes(so.status) && so.payment_gate_status !== 'blocked')
          .map((so) => ({ id: so.id, payment_gate_status: so.payment_gate_status || 'awaiting_payment' })),
      ];
    }
    if (sql.includes('SELECT id, payment_gate_status FROM prescriptions WHERE visit_id = ?')) {
      const vid = Number(params[0]);
      return [
        targetState.prescriptions
          .filter((rx) => rx.visit_id === vid && !['dispensed', 'cancelled'].includes(rx.status) && rx.payment_gate_status !== 'blocked')
          .map((rx) => ({ id: rx.id, payment_gate_status: rx.payment_gate_status || 'awaiting_payment' })),
      ];
    }
    if (sql.startsWith('UPDATE service_orders SET payment_gate_status = ?')) {
      if (params.length === 3) {
        const so = targetState.service_orders.find((x) => x.id === Number(params[2]));
        if (so && so.payment_gate_status !== 'blocked') {
          so.payment_gate_status = params[0];
          so.gate_cleared_by = so.gate_cleared_by || params[1] || null;
          so.gate_cleared_at = so.gate_cleared_at || new Date().toISOString();
        }
      } else if (params.length === 5) {
        const so = targetState.service_orders.find((x) => x.id === Number(params[4]));
        if (so) {
          so.payment_gate_status = params[0];
          so.gate_cleared_by = params[1] ? (so.gate_cleared_by || params[2] || null) : null;
          so.gate_cleared_at = params[3] ? (so.gate_cleared_at || new Date().toISOString()) : null;
        }
      }
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('UPDATE prescriptions SET payment_gate_status = ?')) {
      if (params.length === 3) {
        const rx = targetState.prescriptions.find((x) => x.id === Number(params[2]));
        if (rx && rx.payment_gate_status !== 'blocked') {
          rx.payment_gate_status = params[0];
          rx.gate_cleared_by = rx.gate_cleared_by || params[1] || null;
          rx.gate_cleared_at = rx.gate_cleared_at || new Date().toISOString();
        }
      } else if (params.length === 5) {
        const rx = targetState.prescriptions.find((x) => x.id === Number(params[4]));
        if (rx) {
          rx.payment_gate_status = params[0];
          rx.gate_cleared_by = params[1] ? (rx.gate_cleared_by || params[2] || null) : null;
          rx.gate_cleared_at = params[3] ? (rx.gate_cleared_at || new Date().toISOString()) : null;
        }
      }
      return [{ affectedRows: 1 }];
    }
    if (sql.includes('v.payment_gate_enforced, v.is_emergency_exception') && sql.includes('JOIN visits v ON v.id = o.visit_id')) {
      return [[{ payment_gate_enforced: 0, is_emergency_exception: 0 }]];
    }
    if (sql.includes('SELECT id, payer_type, patient_insurance_id, payment_gate_enforced, is_emergency_exception') && sql.includes('FROM visits')) {
      return [[{ id: 1, payment_gate_enforced: 0, is_emergency_exception: 0 }]];
    }
    if (sql.includes('FROM invoice_items') && sql.includes('GROUP BY item_type')) {
      return [[]];
    }
    if (sql.includes('FROM chart_of_accounts WHERE account_code IN')) {
      return [[]];
    }
    if (sql.includes('SELECT * FROM visits WHERE id = ?')) {
      const v = targetState.visits.find((x) => x.id === Number(params[0]));
      return [v ? [v] : []];
    }
    if (sql.includes('FROM journal_entries WHERE source_type =')) {
      return [[]];
    }
    if (sql.includes('SELECT unit_price FROM drugs WHERE id = ?')) {
      const dr = targetState.drugs.find((d) => d.id === Number(params[0]));
      return [dr ? [{ unit_price: dr.unit_price || 0 }] : []];
    }
    if (sql.includes('FROM department_services ds') && sql.includes("s.service_type = 'consultation'")) {
      const deptId = Number(params[0]);
      const links = (targetState.department_services || []).filter(
        (ds) => Number(ds.department_id) === deptId && (ds.is_active ?? 1) === 1
      );
      const rows = links
        .map((ds) => targetState.services.find((s) => s.id === Number(ds.service_id)))
        .filter((s) => s && s.service_type === 'consultation' && (s.is_active ?? 1) === 1)
        .sort((a, b) => a.id - b.id)
        .slice(0, 1)
        .map((s) => ({ id: s.id }));
      return [rows];
    }
    if (sql.includes('AS unbilled_events_amount') && sql.includes('AS unpaid_invoice_patient_balance')) {
      const list = targetState.visits
        .filter((v) => {
          if (Number(v.is_emergency_exception) === 1) return true;
          if (targetState.service_orders.some((so) => so.visit_id === v.id && so.payment_gate_status === 'emergency_exception')) return true;
          if (targetState.prescriptions.some((rx) => rx.visit_id === v.id && rx.payment_gate_status === 'emergency_exception')) return true;
          return false;
        })
        .map((v) => {
          const p = targetState.patients.find((x) => x.id === v.patient_id) || {};
          const u = v.emergency_authorized_by ? targetState.users.find((x) => x.id === v.emergency_authorized_by) : null;
          const unbilled = (targetState.billing_events || [])
            .filter((be) => be.visit_id === v.id && be.status === 'pending_invoice')
            .reduce((s, be) => s + Number(be.gross_amount || 0), 0);
          const unpaidInv = targetState.invoices
            .filter((i) => i.visit_id === v.id && !['draft', 'cancelled', 'refunded'].includes(i.status))
            .reduce((s, i) => {
              const paid = targetState.payments
                .filter((pay) => pay.invoice_id === i.id && (pay.status || 'recorded') === 'recorded' && pay.method !== 'insurance' && pay.payment_type !== 'insurance')
                .reduce((ps, pay) => ps + (pay.payment_direction === 'outflow' ? -Number(pay.amount || 0) : Number(pay.amount || 0)), 0);
              return s + Math.max(0, Number(i.patient_amount || 0) - paid);
            }, 0);
          return {
            visit_id: v.id,
            visit_no: v.visit_no,
            patient_id: v.patient_id,
            patient_no: p.patient_no || null,
            patient_name: p.full_name || null,
            payer_type: v.payer_type,
            visit_status: v.status,
            is_emergency_exception: v.is_emergency_exception ?? 0,
            emergency_reason: v.emergency_reason || null,
            emergency_authorized_at: v.emergency_authorized_at || null,
            authorized_by_name: u ? u.full_name : null,
            unbilled_events_amount: unbilled,
            unpaid_invoice_patient_balance: unpaidInv,
          };
        });
      return [list];
    }

    // ==================== STAGE 9 HOSPITAL OPERATIONS MOCK HANDLERS ====================
    if (sql.includes('SELECT COALESCE(is_emergency_exception, 0) AS is_emergency_exception FROM visits WHERE id = ?')) {
      const v = targetState.visits.find((x) => x.id === Number(params[0]));
      return [v ? [{ is_emergency_exception: v.is_emergency_exception ?? 0 }] : []];
    }
    if (sql.includes('SELECT COALESCE(is_active, 1) AS is_active FROM services WHERE id = ?')) {
      const s = targetState.services.find((x) => x.id === Number(params[0]));
      return [s ? [{ is_active: s.is_active ?? 1 }] : []];
    }
    if (sql.includes('SELECT id, COALESCE(is_active, 1) AS is_active FROM departments WHERE id = ?')) {
      const d = targetState.departments.find((x) => x.id === Number(params[0]));
      return [d ? [{ id: d.id, is_active: d.is_active ?? 1 }] : []];
    }
    if (sql.includes('SELECT department_id, is_active FROM department_services WHERE service_id = ?')) {
      return [(targetState.department_services || []).filter((ds) => Number(ds.service_id) === Number(params[0]))];
    }
    if (sql.includes('FROM service_orders WHERE visit_id = ? AND service_id = ? AND status = \'ordered\' AND workflow_stage = \'pending\'')) {
      const matches = targetState.service_orders.filter(
        (so) =>
          so.visit_id === Number(params[0]) &&
          so.service_id === Number(params[1]) &&
          so.status === 'ordered' &&
          (so.workflow_stage || 'pending') === 'pending' &&
          (so.priority || 'routine') === params[2] &&
          Number(so.quantity || 1) === Number(params[3]) &&
          String(so.clinical_notes || '') === String(params[4] || '')
      );
      return [matches.slice(0, 1).map((m) => ({ id: m.id }))];
    }
    if (sql.includes('COALESCE(is_active, 1) AS is_active, expiry_date') && sql.includes('FROM drugs WHERE id = ?')) {
      const dr = targetState.drugs.find((d) => d.id === Number(params[0]));
      if (!dr) return [[]];
      const today = new Date().toISOString().slice(0, 10);
      return [[{
        is_active: dr.is_active ?? 1,
        expiry_date: dr.expiry_date || null,
        is_expired: dr.expiry_date && String(dr.expiry_date).slice(0, 10) < today ? 1 : 0,
      }]];
    }
    if (sql.startsWith('INSERT INTO drug_stock_movements')) {
      const id = targetState.nextIds.drug_stock_movements++;
      const isDisp = sql.includes("'dispense'");
      const isRev = sql.includes("'reversal'");
      targetState.drug_stock_movements.push({
        id,
        drug_id: Number(params[0]),
        movement_type: isDisp ? 'dispense' : isRev ? 'reversal' : params[1],
        quantity_delta: Number(isDisp || isRev ? params[1] : params[2]),
        quantity_change: Number(isDisp || isRev ? params[1] : params[2]),
        balance_after: Number(isDisp || isRev ? params[2] : params[3]),
        created_at: new Date().toISOString(),
      });
      return [{ insertId: id }];
    }
    if (sql.includes('SELECT * FROM prescriptions WHERE id = ? FOR UPDATE') || sql.includes('SELECT id, visit_id, drug_id, quantity, dispensed_quantity, status FROM prescriptions WHERE id = ? FOR UPDATE')) {
      const rx = targetState.prescriptions.find((p) => p.id === Number(params[0]));
      return [rx ? [rx] : []];
    }
    if (sql.includes('FROM drugs WHERE id = ? FOR UPDATE') && (sql.includes('is_expired') || sql.includes('expiry_date_str'))) {
      const dr = targetState.drugs.find((d) => d.id === Number(params[0]));
      if (!dr) return [[]];
      const today = new Date().toISOString().slice(0, 10);
      const expStr = dr.expiry_date ? String(dr.expiry_date).slice(0, 10) : null;
      return [[{
        ...dr,
        expiry_date_str: expStr,
        is_active: dr.is_active ?? 1,
        is_expired: expStr && expStr < today ? 1 : 0,
      }]];
    }
    if (sql.startsWith('INSERT INTO prescription_substitutions')) {
      const id = targetState.nextIds.prescription_substitutions++;
      targetState.prescription_substitutions.push({
        id,
        prescription_id: Number(params[0]),
        original_drug_id: Number(params[1]),
        substitute_drug_id: Number(params[2]),
        reason: params[3],
        protocol_ref: params[4] || null,
        substituted_by: Number(params[5] ?? params[4]),
        substituted_at: new Date().toISOString(),
      });
      return [{ insertId: id }];
    }
    if (sql.startsWith('UPDATE prescriptions SET drug_id = ?, unit_price = ? WHERE id = ?')) {
      const rx = targetState.prescriptions.find((p) => p.id === Number(params[2]));
      if (rx) {
        rx.drug_id = Number(params[0]);
        rx.unit_price = Number(params[1]);
      }
      return [{ affectedRows: rx ? 1 : 0 }];
    }
    if (sql.includes('FROM prescription_substitutions ps')) {
      return [
        targetState.prescription_substitutions
          .filter((ps) => ps.prescription_id === Number(params[0]))
          .map((ps) => ({
            ...ps,
            original_drug_name: targetState.drugs.find((d) => d.id === ps.original_drug_id)?.name || null,
            substitute_drug_name: targetState.drugs.find((d) => d.id === ps.substitute_drug_id)?.name || null,
            substituted_by_name: targetState.users.find((u) => u.id === ps.substituted_by)?.full_name || null,
          })),
      ];
    }
    if (sql.startsWith('UPDATE diagnostic_reports SET patient_identity_verified =')) {
      const dr = targetState.diagnostic_reports.find((r) => r.service_order_id === Number(params[2]));
      if (dr) {
        if (Number(params[0]) === 1) dr.patient_identity_verified = 1;
        if (params[1]) dr.prep_safety_checklist = params[1];
        dr.exam_started_at = dr.exam_started_at || new Date().toISOString();
      }
      return [{ affectedRows: dr ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE diagnostic_reports SET exam_started_at = COALESCE(exam_started_at, NOW()), exam_completed_at = NOW()')) {
      const dr = targetState.diagnostic_reports.find((r) => r.service_order_id === Number(params[1]));
      if (dr) {
        dr.exam_started_at = dr.exam_started_at || new Date().toISOString();
        dr.exam_completed_at = new Date().toISOString();
        dr.exam_completed_by = Number(params[0]);
      }
      return [{ affectedRows: dr ? 1 : 0 }];
    }
    if (sql.includes('SELECT id, service_order_id, abnormal_flag, result_status, critical_acknowledged_at FROM diagnostic_reports WHERE id = ? FOR UPDATE') ||
        sql.includes('SELECT * FROM diagnostic_reports WHERE id = ? FOR UPDATE')) {
      return [targetState.diagnostic_reports.filter((r) => r.id === Number(params[0]))];
    }
    if (sql.startsWith('UPDATE diagnostic_reports SET critical_notified_at = COALESCE')) {
      const dr = targetState.diagnostic_reports.find((r) => r.id === Number(params[2]));
      if (dr) {
        dr.critical_notified_at = dr.critical_notified_at || new Date().toISOString();
        dr.critical_acknowledged_by = Number(params[0]);
        dr.critical_acknowledged_at = new Date().toISOString();
        dr.critical_escalation_notes = params[1];
      }
      return [{ affectedRows: dr ? 1 : 0 }];
    }
    if (sql.startsWith('INSERT INTO diagnostic_report_amendments')) {
      const id = targetState.nextIds.diagnostic_report_amendments++;
      targetState.diagnostic_report_amendments.push({
        id,
        report_id: Number(params[0]),
        service_order_id: Number(params[1]),
        previous_result_text: params[2],
        previous_impression: params[3],
        previous_numeric_value: params[4],
        previous_abnormal_flag: params[5],
        new_result_text: params[6],
        new_impression: params[7],
        new_numeric_value: params[8],
        new_abnormal_flag: params[9],
        amendment_reason: params[10],
        amended_by: Number(params[11]),
        amended_at: new Date().toISOString(),
      });
      return [{ insertId: id }];
    }
    if (sql.startsWith('UPDATE diagnostic_reports SET numeric_value = ?') && sql.includes('amendment_count = COALESCE(amendment_count, 0) + 1')) {
      const dr = targetState.diagnostic_reports.find((r) => r.id === Number(params[9]));
      if (dr) {
        dr.numeric_value = params[0];
        dr.unit = params[1];
        dr.reference_range = params[2];
        dr.abnormal_flag = params[3];
        dr.result_text = params[4];
        dr.impression = params[5];
        dr.result_notes = params[6];
        dr.amendment_count = Number(dr.amendment_count || 0) + 1;
        dr.last_amended_by = Number(params[7]);
        dr.last_amended_at = new Date().toISOString();
        if (params[8] === 'critical') dr.critical_notified_at = dr.critical_notified_at || new Date().toISOString();
      }
      return [{ affectedRows: dr ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE service_orders SET result_text = ? WHERE id = ?')) {
      const so = targetState.service_orders.find((x) => x.id === Number(params[1]));
      if (so) so.result_text = params[0];
      return [{ affectedRows: so ? 1 : 0 }];
    }
    if (sql.includes('FROM diagnostic_report_amendments dra')) {
      return [
        targetState.diagnostic_report_amendments
          .filter((a) => a.report_id === Number(params[0]))
          .sort((a, b) => b.id - a.id)
          .map((a) => ({
            ...a,
            amended_by_name: targetState.users.find((u) => u.id === a.amended_by)?.full_name || null,
          })),
      ];
    }

    // Stage 9 Admission Requests, Inpatient Admissions, Bed Transfers, Nursing Assessments, MAR, Referrals, Consents & Incidents
    if (sql.includes('SELECT id, is_active FROM wards WHERE id = ?')) {
      return [targetState.wards.filter((w) => w.id === Number(params[0])).map((w) => ({ id: w.id, is_active: w.is_active ?? 1 }))];
    }
    if (sql.includes("SELECT id FROM admissions WHERE patient_id = ? AND status = 'admitted'")) {
      return [targetState.admissions.filter((a) => a.patient_id === Number(params[0]) && a.status === 'admitted')];
    }
    if (sql.includes("SELECT id FROM admission_requests WHERE visit_id = ? AND status = 'requested'")) {
      return [targetState.admission_requests.filter((r) => r.visit_id === Number(params[0]) && r.status === 'requested')];
    }
    if (sql.startsWith('INSERT INTO admission_requests')) {
      const id = targetState.nextIds.admission_requests++;
      targetState.admission_requests.push({
        id,
        request_no: params[0],
        visit_id: Number(params[1]),
        patient_id: Number(params[2]),
        consultation_id: params[3] ? Number(params[3]) : null,
        requested_by: Number(params[4]),
        preferred_ward_id: params[5] ? Number(params[5]) : null,
        urgency: params[6],
        admission_reason: params[7],
        provisional_diagnosis: params[8],
        clinical_notes: params[9],
        status: 'requested',
        requested_at: new Date().toISOString(),
      });
      return [{ insertId: id }];
    }
    if (sql.includes('FROM admission_requests ar')) {
      let list = [...targetState.admission_requests];
      let idx = 0;
      if (sql.includes('ar.id = ?')) list = list.filter((r) => r.id === Number(params[idx++]));
      if (sql.includes('ar.status = ?')) list = list.filter((r) => r.status === params[idx++]);
      if (sql.includes('ar.visit_id = ?')) list = list.filter((r) => r.visit_id === Number(params[idx++]));
      if (sql.includes('ar.patient_id = ?')) list = list.filter((r) => r.patient_id === Number(params[idx++]));
      return [
        list.sort((a, b) => b.id - a.id).map((r) => ({
          ...r,
          visit_no: targetState.visits.find((v) => v.id === r.visit_id)?.visit_no || 'VIS',
          patient_no: targetState.patients.find((p) => p.id === r.patient_id)?.patient_no || 'PT',
          patient_name: targetState.patients.find((p) => p.id === r.patient_id)?.full_name || 'Patient',
          preferred_ward_name: r.preferred_ward_id ? targetState.wards.find((w) => w.id === r.preferred_ward_id)?.ward_name || null : null,
          requested_by_name: targetState.users.find((u) => u.id === r.requested_by)?.full_name || null,
        })),
      ];
    }
    if (sql.includes('SELECT * FROM admission_requests WHERE id = ? LIMIT 1') || sql.includes('SELECT * FROM admission_requests WHERE id = ? FOR UPDATE')) {
      return [targetState.admission_requests.filter((r) => r.id === Number(params[0]))];
    }
    if (sql.startsWith("UPDATE admission_requests SET status = 'admitted'")) {
      const r = targetState.admission_requests.find((x) => x.id === Number(params[3]));
      if (r) {
        r.status = 'admitted';
        r.reviewed_by = Number(params[0]);
        r.reviewed_at = new Date().toISOString();
        r.review_notes = params[1];
        r.admission_id = Number(params[2]);
      }
      return [{ affectedRows: r ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE admission_requests SET status =')) {
      const r = targetState.admission_requests.find((x) => x.id === Number(params[3]));
      if (r) {
        r.status = params[0];
        r.reviewed_by = Number(params[1]);
        r.reviewed_at = new Date().toISOString();
        r.review_notes = params[2];
      }
      return [{ affectedRows: r ? 1 : 0 }];
    }
    if (sql.includes('SELECT b.*, w.is_active AS ward_active, w.ward_name FROM beds b JOIN wards w')) {
      const b = targetState.beds.find((x) => x.id === Number(params[0]));
      if (!b) return [[]];
      const w = targetState.wards.find((x) => x.id === b.ward_id) || {};
      return [[{ ...b, ward_active: w.is_active ?? 1, ward_name: w.ward_name || 'Ward' }]];
    }
    if (sql.includes("SELECT id FROM admissions WHERE bed_id = ? AND status = 'admitted'")) {
      return [targetState.admissions.filter((a) => a.bed_id === Number(params[0]) && a.status === 'admitted')];
    }
    if (sql.includes("SELECT id FROM admissions WHERE (visit_id = ? OR patient_id = ?) AND status = 'admitted'")) {
      return [targetState.admissions.filter((a) => (a.visit_id === Number(params[0]) || a.patient_id === Number(params[1])) && a.status === 'admitted')];
    }
    if (sql.startsWith('INSERT INTO bed_transfers')) {
      const id = targetState.nextIds.bed_transfers++;
      targetState.bed_transfers.push({
        id,
        admission_id: Number(params[0]),
        from_bed_id: params[1] ? Number(params[1]) : null,
        to_bed_id: Number(params[2]),
        transfer_reason: params[3],
        transferred_by: Number(params[4]),
        transferred_at: new Date().toISOString(),
      });
      return [{ insertId: id }];
    }
    if (sql.startsWith('INSERT INTO inpatient_notes')) {
      const id = targetState.nextIds.inpatient_notes++;
      targetState.inpatient_notes.push({
        id,
        admission_id: Number(params[0]),
        note_type: sql.includes("'admission'") ? 'admission' : params[1],
        clinical_note: sql.includes("'admission'") ? params[1] : params[2],
        recorded_by: Number(sql.includes("'admission'") ? params[2] : params[3]),
        recorded_at: new Date().toISOString(),
      });
      return [{ insertId: id }];
    }
    if (sql.startsWith("UPDATE visits SET visit_type = 'IPD'")) {
      const v = targetState.visits.find((x) => x.id === Number(params[2]));
      if (v) {
        v.visit_type = 'IPD';
        v.status = 'in_progress';
        v.admitted_by = Number(params[0]);
        v.bed_no = params[1];
      }
      return [{ affectedRows: v ? 1 : 0 }];
    }
    if (sql.includes('FROM admissions a JOIN patients p ON p.id = a.patient_id JOIN visits v ON v.id = a.visit_id')) {
      const a = targetState.admissions.find((x) => x.id === Number(params[0]));
      if (!a) return [[]];
      const p = targetState.patients.find((x) => x.id === a.patient_id) || {};
      const v = targetState.visits.find((x) => x.id === a.visit_id) || {};
      const b = targetState.beds.find((x) => x.id === a.bed_id) || {};
      const w = b.ward_id ? targetState.wards.find((x) => x.id === b.ward_id) || {} : {};
      return [[{
        ...a,
        patient_no: p.patient_no,
        patient_name: p.full_name,
        allergies: p.allergies || null,
        visit_no: v.visit_no,
        visit_status: v.status,
        bed_number: b.bed_number || null,
        ward_name: w.ward_name || null,
        ward_type: w.ward_type || 'general',
      }]];
    }
    if (sql.includes('FROM inpatient_notes n') || sql.includes('FROM admission_notes an')) {
      return [targetState.inpatient_notes.filter((n) => n.admission_id === Number(params[0]))];
    }
    if (sql.includes('FROM bed_transfers bt')) {
      return [
        targetState.bed_transfers
          .filter((bt) => bt.admission_id === Number(params[0]))
          .map((bt) => ({
            ...bt,
            from_bed_number: bt.from_bed_id ? targetState.beds.find((b) => b.id === bt.from_bed_id)?.bed_number || null : null,
            to_bed_number: targetState.beds.find((b) => b.id === bt.to_bed_id)?.bed_number || null,
          })),
      ];
    }
    if (sql.includes('FROM medication_administrations m')) {
      const byAdm = sql.includes('WHERE m.admission_id = ?');
      return [
        targetState.medication_administrations
          .filter((m) => (byAdm ? m.admission_id === Number(params[0]) : m.visit_id === Number(params[0])))
          .map((m) => ({
            ...m,
            drug_name: targetState.drugs.find((d) => d.id === m.drug_id)?.name || null,
            administered_by_name: targetState.users.find((u) => u.id === m.administered_by)?.full_name || null,
          })),
      ];
    }
    if (sql.includes('FROM nursing_assessments na')) {
      return [
        targetState.nursing_assessments
          .filter((na) => na.visit_id === Number(params[0]))
          .map((na) => ({
            ...na,
            assessed_by_name: targetState.users.find((u) => u.id === na.assessed_by)?.full_name || null,
          })),
      ];
    }
    if (sql.includes('SELECT b.*, w.is_active AS ward_active FROM beds b JOIN wards w ON w.id = b.ward_id WHERE b.id IN')) {
      const ids = params.map(Number);
      return [
        targetState.beds
          .filter((b) => ids.includes(b.id))
          .sort((a, b) => a.id - b.id)
          .map((b) => ({ ...b, ward_active: targetState.wards.find((w) => w.id === b.ward_id)?.is_active ?? 1 })),
      ];
    }
    if (sql.startsWith('UPDATE admissions SET bed_id = ? WHERE id = ?')) {
      const a = targetState.admissions.find((x) => x.id === Number(params[1]));
      if (a) a.bed_id = Number(params[0]);
      return [{ affectedRows: a ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE visits SET bed_no = ? WHERE id = ?')) {
      const v = targetState.visits.find((x) => x.id === Number(params[1]));
      if (v) v.bed_no = params[0];
      return [{ affectedRows: v ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE admissions SET discharge_requested_by = ?')) {
      const a = targetState.admissions.find((x) => x.id === Number(params[2]));
      if (a) {
        a.discharge_requested_by = Number(params[0]);
        a.discharge_requested_at = new Date().toISOString();
        a.discharge_request_notes = params[1];
      }
      return [{ affectedRows: a ? 1 : 0 }];
    }
    if (sql.includes('SELECT payer_type, is_emergency_exception FROM visits WHERE id = ?')) {
      const v = targetState.visits.find((x) => x.id === Number(params[0]));
      return [v ? [{ payer_type: v.payer_type || 'self_pay', is_emergency_exception: v.is_emergency_exception ?? 0 }] : []];
    }
    if (sql.includes('SELECT COALESCE(SUM(patient_amount), 0) AS pat_resp FROM invoices')) {
      const vid = Number(params[0]);
      const patResp = targetState.invoices
        .filter((i) => i.visit_id === vid && !['cancelled', 'refunded', 'draft'].includes(i.status))
        .reduce((s, i) => s + Number(i.patient_amount || 0), 0);
      return [[{ pat_resp: patResp }]];
    }
    if (sql.includes('AS paid_pat FROM payments p JOIN invoices i') || sql.includes('AS paid_amt FROM payments p JOIN invoices i')) {
      const vid = Number(params[0]);
      const paidPat = targetState.payments
        .filter((p) => {
          const inv = targetState.invoices.find((i) => i.id === p.invoice_id);
          return inv && inv.visit_id === vid && (p.status || 'recorded') === 'recorded' && ['patient', 'sponsor'].includes(p.payment_type || 'patient') && p.method !== 'insurance';
        })
        .reduce((s, p) => s + (p.payment_direction === 'outflow' ? -Number(p.amount || 0) : Number(p.amount || 0)), 0);
      return [[{ paid_pat: paidPat, paid_amt: paidPat }]];
    }
    if (sql.includes('SELECT COALESCE(SUM(gross_amount), 0) AS unbilled FROM billing_events')) {
      const vid = Number(params[0]);
      const unbilled = (targetState.billing_events || [])
        .filter((be) => be.visit_id === vid && be.status === 'pending_invoice')
        .reduce((s, be) => s + Number(be.gross_amount || 0), 0);
      return [[{ unbilled }]];
    }
    if (sql.includes('SELECT COALESCE(SUM(i.patient_amount - COALESCE(paid.total_paid, 0)), 0) AS due')) {
      return [[{ due: 0 }]];
    }
    if (sql.startsWith("UPDATE visits SET status = 'completed', discharged_at = NOW()")) {
      const v = targetState.visits.find((x) => x.id === Number(params[0]));
      if (v) v.status = 'completed';
      return [{ affectedRows: v ? 1 : 0 }];
    }
    if (sql.startsWith("UPDATE visit_queues SET queue_status = 'completed' WHERE visit_id = ?")) {
      const q = targetState.visit_queues.find((x) => x.visit_id === Number(params[0]));
      if (q) q.queue_status = 'completed';
      return [{ affectedRows: 1 }];
    }
    if (sql.includes('SELECT id, visit_id, patient_id FROM admissions WHERE id = ?')) {
      return [targetState.admissions.filter((a) => a.id === Number(params[0]))];
    }
    if (sql.startsWith('INSERT INTO nursing_assessments')) {
      const id = targetState.nextIds.nursing_assessments++;
      targetState.nursing_assessments.push({
        id,
        visit_id: Number(params[0]),
        patient_id: Number(params[1]),
        admission_id: params[2] ? Number(params[2]) : null,
        assessment_type: params[3],
        findings: params[4],
        wound_site: params[5],
        care_provided: params[6],
        care_plan: params[7],
        escalation_required: Number(params[8]),
        escalated_to_doctor_id: params[9] ? Number(params[9]) : null,
        handover_to_user_id: params[10] ? Number(params[10]) : null,
        assessed_by: Number(params[11]),
        assessed_at: new Date().toISOString(),
      });
      return [{ insertId: id }];
    }
    if (sql.includes('SELECT id, visit_id, drug_id, status FROM prescriptions WHERE id = ?')) {
      return [targetState.prescriptions.filter((p) => p.id === Number(params[0]))];
    }
    if (sql.includes('SELECT id, name FROM drugs WHERE id = ?')) {
      return [targetState.drugs.filter((d) => d.id === Number(params[0]))];
    }
    if (sql.startsWith('INSERT INTO medication_administrations')) {
      const id = targetState.nextIds.medication_administrations++;
      targetState.medication_administrations.push({
        id,
        prescription_id: params[0] ? Number(params[0]) : null,
        visit_id: Number(params[1]),
        admission_id: params[2] ? Number(params[2]) : null,
        patient_id: Number(params[3]),
        drug_id: Number(params[4]),
        dose_given: params[5],
        route: params[6],
        administration_status: params[7],
        notes: params[8],
        administered_by: Number(params[9]),
        administered_at: new Date().toISOString(),
      });
      return [{ insertId: id }];
    }
    if (sql.includes('SELECT id, visit_id FROM service_orders WHERE id = ?')) {
      return [targetState.service_orders.filter((so) => so.id === Number(params[0]))];
    }
    if (sql.startsWith('INSERT INTO patient_consents')) {
      const id = targetState.nextIds.patient_consents++;
      targetState.patient_consents.push({
        id,
        consent_no: params[0],
        patient_id: Number(params[1]),
        visit_id: params[2] ? Number(params[2]) : null,
        service_order_id: params[3] ? Number(params[3]) : null,
        procedure_name: params[4],
        consent_status: params[5],
        refusal_reason: params[6],
        patient_or_guardian_name: params[7],
        signature_method: params[8],
        witness_user_id: params[9],
        recorded_by: Number(params[10]),
        recorded_at: new Date().toISOString(),
      });
      return [{ insertId: id }];
    }
    if (sql.startsWith('INSERT INTO clinical_incidents')) {
      const id = targetState.nextIds.clinical_incidents++;
      targetState.clinical_incidents.push({
        id,
        incident_no: params[0],
        patient_id: params[1] ? Number(params[1]) : null,
        visit_id: params[2] ? Number(params[2]) : null,
        department_id: params[3] ? Number(params[3]) : null,
        incident_type: params[4],
        severity: params[5],
        description: params[6],
        immediate_action: params[7],
        reported_by: Number(params[8]),
        investigation_status: 'open',
        investigation_findings: null,
        corrective_action: null,
        investigator_id: null,
        reported_at: new Date().toISOString(),
      });
      return [{ insertId: id }];
    }
    if (sql.includes('FROM clinical_incidents WHERE id = ? FOR UPDATE')) {
      return [targetState.clinical_incidents.filter((i) => i.id === Number(params[0]))];
    }
    if (sql.startsWith('UPDATE clinical_incidents SET investigation_status = ?')) {
      const inc = targetState.clinical_incidents.find((i) => i.id === Number(params[5] ?? params[4]));
      if (inc) {
        inc.investigation_status = params[0];
        inc.investigator_id = Number(params[1]);
        inc.investigation_findings = params[2];
        inc.corrective_action = params[3];
      }
      return [{ affectedRows: inc ? 1 : 0 }];
    }
    if (sql.includes('FROM clinical_incidents ci')) {
      return [
        targetState.clinical_incidents.map((ci) => ({
          ...ci,
          reported_by_name: targetState.users.find((u) => u.id === ci.reported_by)?.full_name || null,
          investigator_name: ci.investigator_id ? targetState.users.find((u) => u.id === ci.investigator_id)?.full_name || null : null,
          patient_name: ci.patient_id ? targetState.patients.find((p) => p.id === ci.patient_id)?.full_name || null : null,
        })),
      ];
    }

    throw new Error(`Unmocked SQL query in test harness: ${sql}`);
  }

  let activeTxOutOfBandAudits = null;

  const pool = {
    async execute(sql, params) {
      const prevLen = state.audit_logs.length;
      const res = runQuery(state, sql, params);
      if (activeTxOutOfBandAudits && state.audit_logs.length > prevLen) {
        activeTxOutOfBandAudits.push(...state.audit_logs.slice(prevLen));
      }
      return res;
    },
    async getConnection() {
      return {
        async execute(sql, params) {
          return runQuery(state, sql, params);
        },
        async ping() {},
        release() {},
      };
    },
    async end() {},
  };

  async function verifyConnection() {}

  let nextTxHook = null;

  async function withTransaction(callback) {
    if (typeof nextTxHook === 'function') {
      const hook = nextTxHook;
      nextTxHook = null;
      await hook(state);
    }
    const snapshot = cloneState(state);
    const prevOutOfBand = activeTxOutOfBandAudits;
    activeTxOutOfBandAudits = [];
    const conn = {
      async execute(sql, params) {
        return runQuery(state, sql, params);
      },
    };
    try {
      return await callback(conn);
    } catch (err) {
      // Simulate InnoDB ROLLBACK while preserving out-of-transaction pool.execute audit logs
      const survivedAudits = activeTxOutOfBandAudits || [];
      state = snapshot;
      if (survivedAudits.length > 0) {
        state.audit_logs.push(...survivedAudits);
      }
      throw err;
    } finally {
      activeTxOutOfBandAudits = prevOutOfBand;
    }
  }

  return {
    pool,
    verifyConnection,
    withTransaction,
    getState: () => state,
    setNextTransactionHook: (fn) => {
      nextTxHook = fn;
    },
  };
}

module.exports = {
  createMockDatabase,
  CANONICAL_PERMISSIONS,
};
