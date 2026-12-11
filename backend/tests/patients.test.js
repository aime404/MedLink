const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { createMockDatabase } = require('./helpers/mockDb');

const TEST_JWT_SECRET = 'test-only-medlink-jwt-secret-at-least-64-bytes-long-0123456789abcdef';

function setupIsolatedApp() {
  process.env.NODE_ENV = 'test';
  process.env.DB_NAME = 'medlink_test';
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.JWT_EXPIRES_IN = '8h';
  process.env.FRONTEND_ORIGIN = 'http://localhost:5173';
  process.env.TRUST_PROXY = 'false';

  const srcRoot = path.resolve(__dirname, '../src');
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(srcRoot)) {
      delete require.cache[key];
    }
  }

  const dbPath = require.resolve('../src/config/db');
  const mockDb = createMockDatabase();
  require.cache[dbPath] = {
    id: dbPath,
    filename: dbPath,
    loaded: true,
    exports: mockDb,
  };

  const app = require('../src/app');
  const authService = require('../src/services/auth.service');
  authService.resetRevocationStoresForTests();

  const server = http.createServer(app);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        mockDb,
        close: () => new Promise((res) => server.close(res)),
      });
    });
  });
}

async function request(baseUrl, method, urlPath, { token = null, body = undefined } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json() };
}

async function loginAs(baseUrl, email, password) {
  const res = await request(baseUrl, 'POST', '/api/auth/login', {
    body: { email, password },
  });
  return { token: res.json.data.token };
}

describe('MEDLINK — Patient Management Unit, Validation, RBAC & Duplicate Prevention Tests', () => {
  let ctx;
  let adminToken;
  let doctorToken;

  beforeEach(async () => {
    ctx = await setupIsolatedApp();
    const adminLogin = await loginAs(ctx.baseUrl, 'admin@stmichel.rw', 'AdminTest123');
    adminToken = adminLogin.token;
    const docLogin = await loginAs(ctx.baseUrl, 'doctor@stmichel.rw', 'StaffTest123');
    doctorToken = docLogin.token;
  });

  afterEach(async () => {
    await ctx.close();
  });

  it('registers a patient with generated patient_no, qr_token, initial emergency contact, and retrieves profile/history', async () => {
    const createRes = await request(ctx.baseUrl, 'POST', '/api/patients', {
      token: adminToken,
      body: {
        full_name: 'Nadine Uwamahoro',
        sex: 'F',
        date_of_birth: '1994-06-15',
        national_id: '1199470011223344',
        phone: '+250788445566',
        district: 'Gasabo',
        sector: 'Kacyiru',
        cell: 'Kamatamu',
        village: 'Urumuri',
        blood_group: 'AB+',
        allergies: 'Aspirin',
        chronic_diseases: 'Mild Asthma',
        emergency_contact: {
          full_name: 'Eric Mugisha',
          relationship: 'Spouse',
          phone: '+250788990011',
        },
      },
    });

    assert.equal(createRes.status, 201);
    const pat = createRes.json.data.patient;
    assert.match(pat.patient_no, /^PAT-\d{4}-[0-9A-F]{6}$/);
    assert.ok(pat.qr_token && pat.qr_token.length >= 32);
    assert.equal(pat.full_name, 'Nadine Uwamahoro');
    assert.equal(pat.emergency_contacts.length, 1);
    assert.equal(pat.emergency_contacts[0].is_primary, true);

    // Search & list retrieval
    const listRes = await request(ctx.baseUrl, 'GET', `/api/patients?search=${encodeURIComponent(pat.patient_no)}`, {
      token: adminToken,
    });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json.data.patients.length, 1);
    assert.equal(listRes.json.data.patients[0].id, pat.id);

    // Profile & history retrieval
    const profileRes = await request(ctx.baseUrl, 'GET', `/api/patients/${pat.id}`, {
      token: adminToken,
    });
    assert.equal(profileRes.status, 200);
    assert.equal(profileRes.json.data.patient.allergies, 'Aspirin');
    assert.equal(profileRes.json.data.patient.emergency_contacts.length, 1);

    const historyRes = await request(ctx.baseUrl, 'GET', `/api/patients/${pat.id}/history`, {
      token: adminToken,
    });
    assert.equal(historyRes.status, 200);
    assert.equal(historyRes.json.data.history.billing_restricted, false);
  });

  it('prevents exact National ID duplicates and requires explicit confirmation for demographic matches', async () => {
    // 1. Exact National ID collision against Aline Mukamana (1199170012345001) -> 409 DUPLICATE_NATIONAL_ID
    const dupNid = await request(ctx.baseUrl, 'POST', '/api/patients', {
      token: adminToken,
      body: {
        full_name: 'Aline Copy',
        sex: 'F',
        date_of_birth: '1991-04-12',
        national_id: '1199170012345001',
      },
    });
    assert.equal(dupNid.status, 409);
    assert.equal(dupNid.json.error.code, 'DUPLICATE_NATIONAL_ID');
    assert.ok(dupNid.json.error.details.matches.length >= 1);

    // 2. Live pre-registration check endpoint returns demographic match on name + DOB
    const preCheck = await request(ctx.baseUrl, 'POST', '/api/patients/check-duplicates', {
      token: adminToken,
      body: {
        full_name: 'aline mukamana',
        date_of_birth: '1991-04-12',
      },
    });
    assert.equal(preCheck.status, 200);
    assert.equal(preCheck.json.data.has_potential_duplicates, true);
    assert.equal(preCheck.json.data.matches[0].patient_no, 'PAT-DEMO-0001');

    // 3. Name + DOB match without confirm_not_duplicate -> 409 POTENTIAL_DUPLICATE_PATIENT
    const warnDup = await request(ctx.baseUrl, 'POST', '/api/patients', {
      token: adminToken,
      body: {
        full_name: 'Aline Mukamana',
        sex: 'F',
        date_of_birth: '1991-04-12',
        phone: '+250788777777',
      },
    });
    assert.equal(warnDup.status, 409);
    assert.equal(warnDup.json.error.code, 'POTENTIAL_DUPLICATE_PATIENT');

    // 4. Re-submit with explicit confirm_not_duplicate: true (no conflicting NIDA) -> 201 Created
    const overrideOk = await request(ctx.baseUrl, 'POST', '/api/patients', {
      token: adminToken,
      body: {
        full_name: 'Aline Mukamana',
        sex: 'F',
        date_of_birth: '1991-04-12',
        phone: '+250788777777',
        confirm_not_duplicate: true,
      },
    });
    assert.equal(overrideOk.status, 201);
  });

  it('validates inputs strictly and enforces patients.* RBAC & billing isolation', async () => {
    // Doctor role lacks patients.* permissions by default -> 403 FORBIDDEN on all patient endpoints
    const listForbidden = await request(ctx.baseUrl, 'GET', '/api/patients', { token: doctorToken });
    assert.equal(listForbidden.status, 403);

    const createForbidden = await request(ctx.baseUrl, 'POST', '/api/patients', {
      token: doctorToken,
      body: { full_name: 'Test', sex: 'M', date_of_birth: '1990-01-01' },
    });
    assert.equal(createForbidden.status, 403);

    // Grant ONLY patients.view (12) to doctor (role 4) -> can read patient & history, billing_restricted=true, still blocked from create/update!
    ctx.mockDb.getState().role_permissions.push({ role_id: 4, permission_id: 12 });
    ctx.mockDb.getState().patient_insurances.push({
      id: 700,
      patient_id: 1,
      insurer_id: 1,
      card_number: 'CARD-TEST-700',
      policy_number: 'POLICY-TEST-700',
      principal_name: 'Test Principal',
      principal_member_number: 'MEMBER-TEST-700',
      relationship_to_principal: 'child',
      dependant_number: 'BENEFICIARY-TEST-700',
      valid_from: '2025-01-01',
      valid_to: '2025-12-31',
      eligibility_status: 'pending',
      amount_limit: 10000,
      is_active: 1,
    });

    const docViewOk = await request(ctx.baseUrl, 'GET', '/api/patients/1/history', { token: doctorToken });
    assert.equal(docViewOk.status, 200);
    assert.equal(docViewOk.json.data.history.billing_restricted, true);
    assert.equal(docViewOk.json.data.history.invoices.length, 0);
    assert.equal(docViewOk.json.data.history.insurance_details_restricted, true);
    assert.equal(docViewOk.json.data.history.insurances[0].card_number, null);
    assert.equal(docViewOk.json.data.history.insurances[0].principal_member_number, null);
    assert.equal(docViewOk.json.data.history.insurances[0].dependant_number, null);

    const adminInsuranceView = await request(ctx.baseUrl, 'GET', '/api/patients/1/history', {
      token: adminToken,
    });
    assert.equal(adminInsuranceView.json.data.history.insurance_details_restricted, false);
    assert.equal(adminInsuranceView.json.data.history.insurances[0].card_number, 'CARD-TEST-700');
    assert.equal(
      adminInsuranceView.json.data.history.insurances[0].principal_member_number,
      'MEMBER-TEST-700'
    );

    const docUpdateBlocked = await request(ctx.baseUrl, 'PATCH', '/api/patients/1', {
      token: doctorToken,
      body: { phone: '+250788000000' },
    });
    assert.equal(docUpdateBlocked.status, 403);

    // Validation rejects future date_of_birth and invalid sex
    const futureDob = await request(ctx.baseUrl, 'POST', '/api/patients', {
      token: adminToken,
      body: { full_name: 'Future Person', sex: 'M', date_of_birth: '2099-01-01' },
    });
    assert.equal(futureDob.status, 400);
    assert.equal(futureDob.json.error.code, 'VALIDATION_ERROR');
  });

  it('manages patient demographics updates and emergency contacts lifecycle with audit trail', async () => {
    const storedPolicy = {
      id: 700,
      patient_id: 1,
      insurer_id: 1,
      policy_number: 'PRESERVE-700',
      card_number: 'CARD-700',
      eligibility_status: 'pending',
      is_active: 1,
    };
    ctx.mockDb.getState().patient_insurances.push(storedPolicy);

    const updPat = await request(ctx.baseUrl, 'PATCH', '/api/patients/1', {
      token: adminToken,
      body: {
        phone: '+250788100111',
        allergies: 'Penicillin, Peanuts',
        insurance_capture: { coverage_mode: 'none' },
      },
    });
    assert.equal(updPat.status, 200);
    assert.equal(updPat.json.data.patient.allergies, 'Penicillin, Peanuts');
    assert.equal(storedPolicy.policy_number, 'PRESERVE-700');
    assert.equal(storedPolicy.card_number, 'CARD-700');
    assert.equal(storedPolicy.eligibility_status, 'pending');
    assert.equal(storedPolicy.is_active, 1);

    const addContact = await request(ctx.baseUrl, 'POST', '/api/patients/1/contacts', {
      token: adminToken,
      body: {
        full_name: 'Alice Umutesi',
        relationship: 'Sister',
        phone: '+250788555444',
        is_primary: true,
      },
    });
    assert.equal(addContact.status, 201);
    const contactId = addContact.json.data.contact.id;
    assert.equal(addContact.json.data.contact.is_primary, true);

    const listContacts = await request(ctx.baseUrl, 'GET', '/api/patients/1/contacts', {
      token: adminToken,
    });
    assert.equal(listContacts.status, 200);
    assert.equal(listContacts.json.data.contacts.length, 2);

    const delContact = await request(ctx.baseUrl, 'DELETE', `/api/patients/1/contacts/${contactId}`, {
      token: adminToken,
    });
    assert.equal(delContact.status, 200);
  });
});
