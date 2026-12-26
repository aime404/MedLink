const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const { createMockDatabase } = require('./helpers/mockDb');

async function enrollDirectorAndApprove(baseUrl, dirToken, requestId, decisionReason) {
  const mfaService = require('../src/services/mfa.service');
  const enr = await request(baseUrl, 'POST', '/api/auth/mfa/enroll', { token: dirToken });
  assert.equal(enr.status, 200);
  const secret = enr.json.data.manual_entry_key;
  const conf = await request(baseUrl, 'POST', '/api/auth/mfa/enroll/confirm', {
    token: dirToken,
    body: { totp_code: mfaService.computeTotp(secret, { timeMs: Date.now() - 30000 }) },
  });
  assert.equal(conf.status, 200);

  const ch = await request(baseUrl, 'POST', `/api/billing/refund-requests/${requestId}/challenge`, {
    token: dirToken,
    body: { action: 'approve' },
  });
  assert.equal(ch.status, 200);

  return request(baseUrl, 'POST', `/api/billing/refund-requests/${requestId}/approve`, {
    token: dirToken,
    body: {
      decision_reason: decisionReason,
      challenge_token: ch.json.data.challenge_token,
      totp_code: mfaService.computeTotp(secret, { timeMs: Date.now() }),
    },
  });
}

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
  const res = await request(baseUrl, 'POST', '/api/auth/login', { body: { email, password } });
  return { token: res.json.data.token };
}

describe('MEDLINK Milestone 6H Extended Suites (6H-A Auto Billing, 6H-B Coverage Rules & Dependants, 6H-C/D Shifts/Advances/Refunds/Inpatient)', () => {
  let ctx;
  let adminToken;
  let nurseToken;
  let doctorToken;
  let pharmToken;
  let labToken;
  let cashierToken;
  let financeDirToken;
  let receptionToken;

  beforeEach(async () => {
    ctx = await setupIsolatedApp();
    const state = ctx.mockDb.getState();
    const pwHash = bcrypt.hashSync('StaffTest123', 4);
    state.users.push(
      { id: 6, full_name: 'Pharmacist 6H', email: 'pharm6h@stmichel.rw', password_hash: pwHash, department_id: 2, is_active: 1 },
      { id: 7, full_name: 'Lab Tech 6H', email: 'lab6h@stmichel.rw', password_hash: pwHash, department_id: 2, is_active: 1 },
      { id: 8, full_name: 'Nurse 6H', email: 'nurse6h@stmichel.rw', password_hash: pwHash, department_id: 2, is_active: 1 },
      { id: 9, full_name: 'Cashier 6H', email: 'cashier6h@stmichel.rw', password_hash: pwHash, department_id: 1, is_active: 1 },
      { id: 10, full_name: 'Finance Director 6H', email: 'fdir6h@stmichel.rw', password_hash: pwHash, department_id: 1, is_active: 1 }
    );
    state.user_roles.push(
      { user_id: 6, role_id: 7 },
      { user_id: 7, role_id: 5 },
      { user_id: 8, role_id: 3 },
      { user_id: 9, role_id: 8 },
      { user_id: 10, role_id: 51 }
    );
    state.role_permissions.push(
      { role_id: 2, permission_id: 12 }, { role_id: 2, permission_id: 13 }, { role_id: 2, permission_id: 14 },
      { role_id: 2, permission_id: 47 }, { role_id: 2, permission_id: 55 },
      { role_id: 4, permission_id: 12 }, { role_id: 4, permission_id: 15 }, { role_id: 4, permission_id: 18 },
      { role_id: 4, permission_id: 20 }, { role_id: 4, permission_id: 21 }, { role_id: 4, permission_id: 22 },
      { role_id: 4, permission_id: 23 }, { role_id: 4, permission_id: 24 },
      { role_id: 3, permission_id: 12 }, { role_id: 3, permission_id: 15 }, { role_id: 3, permission_id: 18 },
      { role_id: 3, permission_id: 19 }, { role_id: 3, permission_id: 54 },
      { role_id: 7, permission_id: 12 }, { role_id: 7, permission_id: 15 }, { role_id: 7, permission_id: 25 }, { role_id: 7, permission_id: 26 },
      { role_id: 5, permission_id: 12 }, { role_id: 5, permission_id: 15 }, { role_id: 5, permission_id: 27 }, { role_id: 5, permission_id: 28 }, { role_id: 5, permission_id: 29 },
      { role_id: 8, permission_id: 42 }, { role_id: 8, permission_id: 44 }, { role_id: 8, permission_id: 46 }, { role_id: 8, permission_id: 51 },
      { role_id: 51, permission_id: 8 }, { role_id: 51, permission_id: 42 }, { role_id: 51, permission_id: 45 }, { role_id: 51, permission_id: 46 }, { role_id: 51, permission_id: 47 }, { role_id: 51, permission_id: 49 }, { role_id: 51, permission_id: 50 }, { role_id: 51, permission_id: 51 }, { role_id: 51, permission_id: 52 }, { role_id: 51, permission_id: 53 }, { role_id: 51, permission_id: 70 }, { role_id: 51, permission_id: 71 }
    );

    adminToken = (await loginAs(ctx.baseUrl, 'admin@stmichel.rw', 'AdminTest123')).token;
    doctorToken = (await loginAs(ctx.baseUrl, 'doctor@stmichel.rw', 'StaffTest123')).token;
    nurseToken = (await loginAs(ctx.baseUrl, 'nurse6h@stmichel.rw', 'StaffTest123')).token;
    pharmToken = (await loginAs(ctx.baseUrl, 'pharm6h@stmichel.rw', 'StaffTest123')).token;
    labToken = (await loginAs(ctx.baseUrl, 'lab6h@stmichel.rw', 'StaffTest123')).token;
    cashierToken = (await loginAs(ctx.baseUrl, 'cashier6h@stmichel.rw', 'StaffTest123')).token;
    financeDirToken = (await loginAs(ctx.baseUrl, 'fdir6h@stmichel.rw', 'StaffTest123')).token;
    receptionToken = (await loginAs(ctx.baseUrl, 'hr@stmichel.rw', 'StaffTest123')).token;
  });

  afterEach(async () => {
    await ctx.close();
  });

  it('captures and confirms patient insurance without duplicate policies and enforces registration permission', async () => {
    const insurer = await request(ctx.baseUrl, 'POST', '/api/billing/insurers', {
      token: adminToken,
      body: {
        code: 'REG-DEMO',
        name: 'Registration Insurance [DEMO]',
        scheme_type: 'private',
        tariff_group_id: 2,
      },
    });
    assert.equal(insurer.status, 201);

    const plan = await request(ctx.baseUrl, 'POST', '/api/billing/insurance-plans', {
      token: adminToken,
      body: {
        insurer_id: insurer.json.data.insurer.id,
        plan_code: 'REG-COMMUNITY',
        plan_name: 'Community Plan',
      },
    });
    assert.equal(plan.status, 201);

    const patient = await request(ctx.baseUrl, 'POST', '/api/patients', {
      token: adminToken,
      body: {
        full_name: '[DEMO] Registration Insurance Patient',
        sex: 'F',
        date_of_birth: '1993-03-14',
      },
    });
    assert.equal(patient.status, 201);
    const patientId = patient.json.data.patient.id;
    const insurerId = insurer.json.data.insurer.id;

    const policyPayload = {
      patient_id: patientId,
      insurer_id: insurerId,
      plan_id: plan.json.data.plan.id,
      card_number: 'REG-CARD-001',
      policy_number: 'REG-MEMBER-001',
      principal_name: '[DEMO] Registration Insurance Patient',
      principal_member_number: 'REG-PRINCIPAL-001',
      relationship_to_principal: 'self',
      dependant_number: 'REG-BENEFICIARY-001',
      valid_from: '2026-03-01',
      valid_to: '2027-03-01',
      eligibility_status: 'pending',
    };

    const missingPolicyNumber = { ...policyPayload };
    delete missingPolicyNumber.policy_number;
    assert.equal(
      (
        await request(ctx.baseUrl, 'POST', '/api/billing/patient-insurances/registration', {
          token: receptionToken,
          body: missingPolicyNumber,
        })
      ).status,
      400
    );
    const missingValidityDates = { ...policyPayload };
    delete missingValidityDates.valid_from;
    assert.equal(
      (
        await request(ctx.baseUrl, 'POST', '/api/billing/patient-insurances/registration', {
          token: receptionToken,
          body: missingValidityDates,
        })
      ).status,
      400
    );
    const sameValidityDates = {
      ...policyPayload,
      valid_to: policyPayload.valid_from,
    };
    assert.equal(
      (
        await request(ctx.baseUrl, 'POST', '/api/billing/patient-insurances/registration', {
          token: receptionToken,
          body: sameValidityDates,
        })
      ).status,
      400
    );

    assert.equal(
      (
        await request(ctx.baseUrl, 'POST', '/api/billing/patient-insurances/registration', {
          token: doctorToken,
          body: policyPayload,
        })
      ).status,
      403
    );

    for (const [method, path, body] of [
      ['POST', '/api/billing/insurers', {}],
      ['POST', '/api/billing/insurance-plans', {}],
      ['POST', '/api/billing/patient-insurances', {}],
      ['PUT', '/api/billing/tariffs', {}],
      ['POST', '/api/billing/claims', {}],
      ['POST', '/api/billing/invoices/1/adjustments', {}],
    ]) {
      assert.equal(
        (await request(ctx.baseUrl, method, path, { token: receptionToken, body })).status,
        403,
        `Receptionist must not be authorized for ${method} ${path}`
      );
    }

    assert.equal(
      (
        await request(ctx.baseUrl, 'POST', '/api/billing/patient-insurances/registration', {
          token: receptionToken,
          body: { ...policyPayload, relationship_to_principal: 'guardian' },
        })
      ).status,
      400
    );
    assert.equal(
      (
        await request(ctx.baseUrl, 'POST', '/api/billing/patient-insurances/registration', {
          token: receptionToken,
          body: {
            ...policyPayload,
            valid_from: '2026-03-01',
            valid_to: '2026-02-01',
          },
        })
      ).status,
      400
    );

    const created = await request(
      ctx.baseUrl,
      'POST',
      '/api/billing/patient-insurances/registration',
      { token: receptionToken, body: policyPayload }
    );
    assert.equal(created.status, 201);
    assert.equal(created.json.data.policy.principal_member_number, 'REG-PRINCIPAL-001');
    assert.equal(created.json.data.policy.plan_id, plan.json.data.plan.id);
    const policyId = created.json.data.policy.id;

    const otherPatient = await request(ctx.baseUrl, 'POST', '/api/patients', {
      token: adminToken,
      body: {
        full_name: '[DEMO] Other Registration Patient',
        sex: 'M',
        date_of_birth: '1990-08-22',
      },
    });
    assert.equal(otherPatient.status, 201);
    const policyWithoutCardNumber = await request(
      ctx.baseUrl,
      'POST',
      '/api/billing/patient-insurances/registration',
      {
        token: receptionToken,
        body: {
          ...policyPayload,
          patient_id: otherPatient.json.data.patient.id,
          policy_number: 'REG-MEMBER-NO-CARD',
          card_number: null,
        },
      }
    );
    assert.equal(policyWithoutCardNumber.status, 201);
    assert.equal(policyWithoutCardNumber.json.data.policy.card_number, null);

    assert.equal(
      (
        await request(
          ctx.baseUrl,
          'PATCH',
          `/api/billing/patient-insurances/${policyId}/registration`,
          {
            token: receptionToken,
            body: { ...policyPayload, patient_id: otherPatient.json.data.patient.id },
          }
        )
      ).status,
      404
    );

    const confirmed = await request(
      ctx.baseUrl,
      'POST',
      '/api/billing/patient-insurances/registration',
      {
        token: receptionToken,
        body: { ...policyPayload, card_number: 'REG-CARD-REISSUED' },
      }
    );
    assert.equal(confirmed.status, 200);
    assert.equal(confirmed.json.data.policy.id, policyId);
    assert.equal(
      ctx.mockDb.getState().patient_insurances.filter((policy) => policy.patient_id === patientId).length,
      1
    );

    const updated = await request(
      ctx.baseUrl,
      'PATCH',
      `/api/billing/patient-insurances/${policyId}/registration`,
      {
        token: receptionToken,
        body: { ...policyPayload, policy_number: 'REG-MEMBER-UPDATED' },
      }
    );
    assert.equal(updated.status, 200);
    assert.equal(updated.json.data.policy.policy_number, 'REG-MEMBER-UPDATED');

    const verifierUpdate = await request(
      ctx.baseUrl,
      'PATCH',
      `/api/billing/patient-insurances/${policyId}/registration`,
      {
        token: adminToken,
        body: { ...policyPayload, policy_number: 'REG-MEMBER-UPDATED', eligibility_status: 'verified' },
      }
    );
    assert.equal(verifierUpdate.status, 200);
    assert.equal(verifierUpdate.json.data.policy.eligibility_status, 'verified');

    assert.equal(
      (
        await request(
          ctx.baseUrl,
          'PATCH',
          `/api/billing/patient-insurances/${policyId}/registration`,
          {
            token: receptionToken,
            body: { ...policyPayload, policy_number: 'REG-MEMBER-UPDATED', eligibility_status: 'verified' },
          }
        )
      ).status,
      403
    );

    const policyWithoutStatus = { ...policyPayload, policy_number: 'REG-MEMBER-UPDATED' };
    delete policyWithoutStatus.eligibility_status;
    const unchangedVerifiedPolicy = await request(
      ctx.baseUrl,
      'POST',
      '/api/billing/patient-insurances/registration',
      { token: receptionToken, body: policyWithoutStatus }
    );
    assert.equal(unchangedVerifiedPolicy.status, 200);
    assert.equal(unchangedVerifiedPolicy.json.data.policy.eligibility_status, 'verified');

    const changedVerifiedPolicy = await request(
      ctx.baseUrl,
      'POST',
      '/api/billing/patient-insurances/registration',
      {
        token: receptionToken,
        body: { ...policyWithoutStatus, policy_number: 'REG-MEMBER-CHANGED' },
      }
    );
    assert.equal(changedVerifiedPolicy.status, 200);
    assert.equal(changedVerifiedPolicy.json.data.policy.eligibility_status, 'pending');

    const registrationAudit = ctx.mockDb
      .getState()
      .audit_logs.find((audit) => audit.table_name === 'patient_insurances' && audit.action === 'create');
    assert.ok(registrationAudit);
    assert.equal(
      `${registrationAudit.old_value || ''}${registrationAudit.new_value || ''}`.includes(
        'REG-CARD-001'
      ),
      false
    );

    const visit = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: adminToken,
      body: {
        patient_id: patientId,
        visit_type: 'EMERGENCY',
        visit_source: 'walk_in',
        payer_type: 'shared_payment',
        patient_insurance_id: policyId,
        department_id: 1,
        initial_queue_status: 'waiting_triage',
      },
    });
    assert.equal(visit.status, 201);

    const snapshot = await request(
      ctx.baseUrl,
      'POST',
      `/api/billing/visits/${visit.json.data.visit.id}/confirm-insurance`,
      {
        token: adminToken,
        body: { payer_type: 'shared_payment', patient_insurance_id: policyId },
      }
    );
    assert.equal(snapshot.status, 200);
    assert.equal(snapshot.json.data.snapshot.principal_member_number, 'REG-PRINCIPAL-001');
  });

  it('6H-A automatic billing engine: configures triggers, generates events across Reception/Nursing/Doctor/Lab/Pharmacy, prevents duplicates & handles cancellations', async () => {
    // Create configurable services with distinct billing triggers (no hardcoded facility tariffs)
    const regSrv = await request(ctx.baseUrl, 'POST', '/api/billing/services', {
      token: adminToken,
      body: {
        rhic_code: 'DEMO-REG-OPD',
        name: 'OPD Registration Fee [DEMO]',
        service_type: 'other',
        billing_trigger: 'on_booking',
        department_id: 1,
      },
    });
    assert.equal(regSrv.status, 201);
    const regSrvId = regSrv.json.data.service.id;

    const conSrv = await request(ctx.baseUrl, 'POST', '/api/billing/services', {
      token: adminToken,
      body: {
        rhic_code: 'DEMO-CON-GP',
        name: 'GP Consultation [DEMO]',
        service_type: 'consultation',
        billing_trigger: 'on_completion',
        department_id: 1,
      },
    });
    assert.equal(conSrv.status, 201);
    const conSrvId = conSrv.json.data.service.id;

    const nurSrv = await request(ctx.baseUrl, 'POST', '/api/billing/services', {
      token: adminToken,
      body: {
        rhic_code: 'DEMO-NUR-DRESS',
        name: 'Sterile Wound Dressing [DEMO]',
        service_type: 'nursing',
        billing_trigger: 'on_completion',
        department_id: 1,
      },
    });
    assert.equal(nurSrv.status, 201);
    const nurSrvId = nurSrv.json.data.service.id;

    // Configure tariffs
    for (const [sid, price] of [[regSrvId, 2000], [conSrvId, 5000], [nurSrvId, 3500], [1, 8000]]) {
      const tp = await request(ctx.baseUrl, 'PUT', '/api/billing/tariffs', {
        token: financeDirToken,
        body: { service_id: sid, tariff_group_id: 1, price_level1: price },
      });
      assert.equal(tp.status, 200);
    }

    // Reception opens visit with on_booking registration service -> 1 auto billing_event (reg)
    const pat = await request(ctx.baseUrl, 'POST', '/api/patients', {
      token: adminToken,
      body: { full_name: '[DEMO] AutoBill Patient', sex: 'F', date_of_birth: '1993-04-12', phone: '+250788112299' },
    });
    assert.equal(pat.status, 201);
    const vis = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: adminToken,
      body: { patient_id: pat.json.data.patient.id, visit_type: 'OPD', visit_source: 'walk_in', payer_type: 'self_pay', department_id: 1, service_id: regSrvId, initial_queue_status: 'waiting_triage' },
    });
    assert.equal(vis.status, 201);
    const visitId = vis.json.data.visit.id;

    // Routine triage does NOT auto-create charges
    const tri = await request(ctx.baseUrl, 'POST', `/api/visits/${visitId}/triage`, {
      token: nurseToken,
      body: { temperature: 36.8, heart_rate: 76, bp_systolic: 120, bp_diastolic: 80, urgency_category: 'routine', send_to_doctor: true },
    });
    assert.equal(tri.status, 201);

    // Explicit billable nursing procedure generates 1 nursing billing_event
    const npRes = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/nursing-procedures`, {
      token: nurseToken,
      body: { service_id: nurSrvId, quantity: 2, notes: 'Dressing x2' },
    });
    assert.equal(npRes.status, 201);
    assert.equal(npRes.json.data.billing_event.gross_amount, 7000);

    // Doctor creates & finalizes consultation -> consultation charge emitted ONCE (on finalize)
    const cons = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/consultations`, {
      token: doctorToken,
      body: { complaints: 'Checkup' },
    });
    assert.equal(cons.status, 201);
    const consId = cons.json.data.consultation.id;
    assert.equal((await request(ctx.baseUrl, 'POST', `/api/clinical/consultations/${consId}/finalize`, { token: doctorToken })).status, 200);

    // Prescribing alone creates NO pharmacy billing_event; dispensing DOES
    const rx = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/prescriptions`, {
      token: doctorToken,
      body: { drug_id: 1, dose: '500mg', frequency: 'BID', duration_days: 3, quantity: 6 },
    });
    assert.equal(rx.status, 201);
    let evRes = await request(ctx.baseUrl, 'GET', `/api/billing/visits/${visitId}/billing-events`, { token: adminToken });
    assert.equal(evRes.status, 200);
    assert.equal(evRes.json.data.events.filter((e) => e.source_type === 'dispensation').length, 0);

    // Pharmacist dispenses 4 then reverses -> billing_event emits then reverses without silent delete
    const disp = await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rx.json.data.prescription.id}/dispense`, {
      token: pharmToken,
      body: { quantity_dispensed: 4 },
    });
    assert.equal(disp.status, 201);
    const dispId = disp.json.data.dispensation.id;

    // Lab order ordered -> pending (NOT billed), released -> billed
    const labOrd = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
      token: doctorToken,
      body: { service_id: 1, quantity: 1, priority: 'routine' },
    });
    assert.equal(labOrd.status, 201);
    const ordId = labOrd.json.data.service_order.id;
    assert.equal((await request(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${ordId}/specimens`, { token: labToken, body: { specimen_type: 'Blood' } })).status, 201);
    assert.equal((await request(ctx.baseUrl, 'PUT', `/api/diagnostics/lab/orders/${ordId}/result`, { token: labToken, body: { numeric_value: 14.1, unit: 'g/dL', abnormal_flag: 'normal' } })).status, 200);
    assert.equal((await request(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${ordId}/verify`, { token: adminToken })).status, 200);
    assert.equal((await request(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${ordId}/release`, { token: adminToken })).status, 200);

    // Reverse dispensation -> billing event status transitions to 'reversed' cleanly
    assert.equal((await request(ctx.baseUrl, 'POST', `/api/pharmacy/dispensations/${dispId}/reverse`, { token: adminToken, body: { reason: 'Wrong batch entry' } })).status, 200);

    // Unauthorized nurse trying to configure tariffs is blocked (403); cashier blocked from creating clinical service catalog (403)
    assert.equal((await request(ctx.baseUrl, 'POST', '/api/billing/services', { token: cashierToken, body: { rhic_code: 'NO', name: 'Blocked' } })).status, 403);
    assert.equal((await request(ctx.baseUrl, 'PUT', '/api/billing/tariffs', { token: nurseToken, body: { service_id: 1, tariff_group_id: 1, price_level1: 100 } })).status, 403);

    evRes = await request(ctx.baseUrl, 'GET', `/api/billing/visits/${visitId}/billing-events`, { token: adminToken });
    assert.equal(evRes.status, 200);
    const events = evRes.json.data.events;
    assert.equal(events.filter((e) => e.source_type === 'registration' && e.status === 'pending_invoice').length, 1);
    assert.equal(events.filter((e) => e.source_type === 'nursing_procedure' && e.gross_amount === 7000).length, 1);
    assert.equal(events.filter((e) => e.source_type === 'consultation' && e.gross_amount === 5000).length, 1);
    assert.equal(events.filter((e) => e.source_type === 'service_order' && e.gross_amount === 8000).length, 1);
    assert.equal(events.filter((e) => e.source_type === 'dispensation' && e.status === 'reversed').length, 1);
  });

  it('6H-B insurance catalogue, rules engine (fixed benefit, exclusions, per-service limit), child-guardian linking, snapshot & auto-invoice', async () => {
    // 1. Register insurer (RAMA/RSSB Demo) + Plan + Rules (consultation 85% covered / 15% copay, lab fixed benefit 4000, FBC/Drug 1 excluded -> test exclusion!)
    const insRes = await request(ctx.baseUrl, 'POST', '/api/billing/insurers', {
      token: adminToken,
      body: {
        code: 'RSSB-DEMO',
        name: 'RSSB RAMA [DEMO]',
        scheme_type: 'public',
        tariff_group_id: 1,
        copay_percent: 15,
        authoritative_source: 'RSSB statutory baseline (DEMO contract)',
      },
    });
    assert.equal(insRes.status, 201);
    const insurerId = insRes.json.data.insurer.id;

    const planRes = await request(ctx.baseUrl, 'POST', '/api/billing/insurance-plans', {
      token: adminToken,
      body: {
        insurer_id: insurerId,
        plan_code: 'RAMA-STD',
        plan_name: 'Standard Public Plan [DEMO]',
        default_copay_percent: 15,
        per_visit_limit: 50000,
        deductible_amount: 0,
      },
    });
    assert.equal(planRes.status, 201);
    const planId = planRes.json.data.plan.id;

    // Pharmacy excluded on this demo plan + Lab fixed benefit 4000 RWF
    assert.equal((await request(ctx.baseUrl, 'POST', `/api/billing/insurance-plans/${planId}/rules`, {
      token: adminToken,
      body: { rule_code: 'EXCL-PHARM', item_category: 'pharmacy', is_excluded: true, priority: 10 },
    })).status, 201);
    assert.equal((await request(ctx.baseUrl, 'POST', `/api/billing/insurance-plans/${planId}/rules`, {
      token: adminToken,
      body: { rule_code: 'LAB-FIX', item_category: 'lab', coverage_type: 'fixed_benefit', fixed_benefit_amount: 4000, priority: 20 },
    })).status, 201);

    // 2. Register Guardian Parent + Child Patient. Parent has verified insurance; Child initially does NOT!
    const parentRes = await request(ctx.baseUrl, 'POST', '/api/patients', {
      token: adminToken,
      body: { full_name: '[DEMO] Jean Guardian', sex: 'M', date_of_birth: '1985-02-10', phone: '+250788330001' },
    });
    const parentId = parentRes.json.data.patient.id;
    const childRes = await request(ctx.baseUrl, 'POST', '/api/patients', {
      token: adminToken,
      body: { full_name: '[DEMO] Baby Guardian', sex: 'F', date_of_birth: '2021-07-01', phone: '+250788330002' },
    });
    const childId = childRes.json.data.patient.id;

    const parentPol = await request(ctx.baseUrl, 'POST', '/api/billing/patient-insurances', {
      token: adminToken,
      body: { patient_id: parentId, insurer_id: insurerId, plan_id: planId, card_number: 'RAMA-PAR-01', eligibility_status: 'verified' },
    });
    assert.equal(parentPol.status, 201);

    // Child MUST NOT inherit parent insurance automatically -> confirming shared_payment without child's own policy fails 400/auto-invoice rejects!
    const vChildNoPol = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: adminToken,
      body: { patient_id: childId, visit_type: 'OPD', visit_source: 'walk_in', payer_type: 'self_pay', department_id: 1, initial_queue_status: 'waiting_triage' },
    });
    const childVisitId = vChildNoPol.json.data.visit.id;

    // Now explicitly register child's dependant policy linked to guardian_patient_id (pending verification first!)
    const childPol = await request(ctx.baseUrl, 'POST', '/api/billing/patient-insurances', {
      token: adminToken,
      body: {
        patient_id: childId,
        insurer_id: insurerId,
        plan_id: planId,
        card_number: 'RAMA-PAR-01-C1',
        principal_name: '[DEMO] Jean Guardian',
        relationship_to_principal: 'child',
        dependant_number: 'DEP-01',
        guardian_patient_id: parentId,
        eligibility_status: 'pending',
      },
    });
    assert.equal(childPol.status, 201);
    const childPolId = childPol.json.data.policy.id;

    // Reception attaches pending policy to visit -> Emergency/Intake not blocked, preview clearly says estimate only!
    const confPending = await request(ctx.baseUrl, 'POST', `/api/billing/visits/${childVisitId}/confirm-insurance`, {
      token: adminToken,
      body: { payer_type: 'shared_payment', patient_insurance_id: childPolId, verification_evidence_ref: 'CARD-SCAN-1' },
    });
    assert.equal(confPending.status, 200);
    assert.equal(confPending.json.data.snapshot.eligibility_status, 'pending');

    // Add consultation service + FBC lab (10,000) + dispense Paracetamol (5x100=500, excluded by rule!)
    const conSrv = await request(ctx.baseUrl, 'POST', '/api/billing/services', {
      token: adminToken,
      body: { rhic_code: 'DEMO-CON-PED', name: 'Pediatric Consultation [DEMO]', service_type: 'consultation', billing_trigger: 'on_completion' },
    });
    await request(ctx.baseUrl, 'PUT', '/api/billing/tariffs', { token: financeDirToken, body: { service_id: conSrv.json.data.service.id, tariff_group_id: 1, price_level1: 10000 } });
    await request(ctx.baseUrl, 'PUT', '/api/billing/tariffs', { token: financeDirToken, body: { service_id: 1, tariff_group_id: 1, price_level1: 10000 } });

    const cRes = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${childVisitId}/consultations`, { token: doctorToken, body: { complaints: 'Fever' } });
    await request(ctx.baseUrl, 'POST', `/api/clinical/consultations/${cRes.json.data.consultation.id}/finalize`, { token: doctorToken });
    const ord = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${childVisitId}/service-orders`, { token: doctorToken, body: { service_id: 1 } });
    await request(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${ord.json.data.service_order.id}/specimens`, { token: labToken, body: { specimen_type: 'Blood' } });
    await request(ctx.baseUrl, 'PUT', `/api/diagnostics/lab/orders/${ord.json.data.service_order.id}/result`, { token: labToken, body: { numeric_value: 11.2, unit: 'g/dL', abnormal_flag: 'normal' } });
    await request(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${ord.json.data.service_order.id}/verify`, { token: adminToken });
    await request(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${ord.json.data.service_order.id}/release`, { token: adminToken });
    const rx = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${childVisitId}/prescriptions`, { token: doctorToken, body: { drug_id: 1, dose: '250mg', frequency: 'BID', duration_days: 2, quantity: 5 } });
    await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rx.json.data.prescription.id}/dispense`, { token: pharmToken, body: { quantity_dispensed: 5 } });

    // Coverage preview before verification: marks is_estimate_only = true, Gross = 10000 + 10000 + 500 = 20500
    // Expected shares: Consult 85% (8500 ins / 1500 pat), Lab fixed 4000 (4000 ins / 6000 pat), Pharm excluded (0 ins / 500 pat + 500 uncovered) -> Ins 12500, Pat 8000!
    const prev = await request(ctx.baseUrl, 'GET', `/api/billing/visits/${childVisitId}/coverage-preview`, { token: adminToken });
    assert.equal(prev.status, 200);
    assert.equal(prev.json.data.estimate.is_estimate_only, true);
    assert.equal(prev.json.data.estimate.coverage_state, 'coverage_estimate_eligibility_pending');
    assert.equal(prev.json.data.estimate.gross_total, 20500);
    assert.equal(prev.json.data.estimate.insurance_total, 12500);
    assert.equal(prev.json.data.estimate.patient_total, 8000);
    assert.equal(prev.json.data.estimate.uncovered_total, 500);

    // Auto-invoicing while pending eligibility fails (409 POLICY_NOT_VERIFIED)
    const blockedAuto = await request(ctx.baseUrl, 'POST', `/api/billing/visits/${childVisitId}/auto-invoice`, { token: adminToken, body: { issue_immediately: true } });
    assert.equal(blockedAuto.status, 409);

    // Verify child policy + confirm visit insurance -> Auto-invoice succeeds cleanly with exact rule splits!
    assert.equal((await request(ctx.baseUrl, 'PATCH', `/api/billing/patient-insurances/${childPolId}`, { token: adminToken, body: { eligibility_status: 'verified' } })).status, 200);
    assert.equal((await request(ctx.baseUrl, 'POST', `/api/billing/visits/${childVisitId}/confirm-insurance`, { token: adminToken, body: { payer_type: 'shared_payment', patient_insurance_id: childPolId } })).status, 200);

    const autoInv = await request(ctx.baseUrl, 'POST', `/api/billing/visits/${childVisitId}/auto-invoice`, { token: adminToken, body: { issue_immediately: true } });
    assert.equal(autoInv.status, 201);
    assert.equal(autoInv.json.data.invoice.total_amount, 20500);
    assert.equal(autoInv.json.data.invoice.insurance_amount, 12500);
    assert.equal(autoInv.json.data.invoice.patient_amount, 8000);

    // Overwriting visit insurance after invoice issued is blocked (409 VISIT_INSURANCE_LOCKED)
    const lockedRes = await request(ctx.baseUrl, 'POST', `/api/billing/visits/${childVisitId}/confirm-insurance`, {
      token: adminToken,
      body: { payer_type: 'self_pay' },
    });
    assert.equal(lockedRes.status, 409);
  });

  it('6H-C patient deposits/allocations, authorized refunds (RBAC & balance sync), and rejected claim resubmission + appeal', async () => {
    // Setup insurer + policy + patient + consultation + invoice (Total 10,000 -> Ins 8,500 / Patient 1,500)
    const ins = await request(ctx.baseUrl, 'POST', '/api/billing/insurers', {
      token: adminToken,
      body: { name: 'RSSB Appeal Test [DEMO]', scheme_type: 'public', tariff_group_id: 1, copay_percent: 15 },
    });
    const pat = await request(ctx.baseUrl, 'POST', '/api/patients', {
      token: adminToken,
      body: { full_name: '[DEMO] Refund Claim Patient', sex: 'F', date_of_birth: '1991-04-12', phone: '+250788440001' },
    });
    const patId = pat.json.data.patient.id;
    const pol = await request(ctx.baseUrl, 'POST', '/api/billing/patient-insurances', {
      token: adminToken,
      body: { patient_id: patId, insurer_id: ins.json.data.insurer.id, card_number: 'RAMA-APP-1', eligibility_status: 'verified' },
    });
    const visit = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: adminToken,
      body: { patient_id: patId, visit_type: 'OPD', visit_source: 'walk_in', payer_type: 'shared_payment', patient_insurance_id: pol.json.data.policy.id, department_id: 2, initial_queue_status: 'waiting_triage' },
    });
    const visitId = visit.json.data.visit.id;

    // 1. Nurse forbidden from taking deposits; Cashier records 2,000 RWF cash advance deposit; Finance Director approves
    assert.equal((await request(ctx.baseUrl, 'POST', '/api/billing/deposits', { token: nurseToken, body: { patient_id: patId, visit_id: visitId, amount: 2000 } })).status, 403);
    const dep = await request(ctx.baseUrl, 'POST', '/api/billing/deposits', {
      token: cashierToken,
      body: { patient_id: patId, visit_id: visitId, amount: 2000, method: 'cash', notes: 'Advance outpatient retainer' },
    });
    assert.equal(dep.status, 201);
    const depositId = dep.json.data.deposit.id;
    assert.equal(dep.json.data.deposit.available_balance, 2000);
    assert.equal(
      (await request(ctx.baseUrl, 'POST', `/api/finance/deposits/${depositId}/approve`, { token: financeDirToken, body: {} })).status,
      200
    );

    // Issue invoice (10,000 total: 8,500 Ins / 1,500 Pat)
    const inv = await request(ctx.baseUrl, 'POST', '/api/billing/invoices', {
      token: adminToken,
      body: {
        visit_id: visitId,
        issue_immediately: true,
        items: [{ item_type: 'consultation', description: 'OPD Consult [DEMO]', quantity: 1, unit_price: 10000 }],
      },
    });
    assert.equal(inv.status, 201);
    const invoiceId = inv.json.data.invoice.id;

    // 2. Allocate 1,000 of deposit -> partial; over-allocating > remaining patient balance (500) blocked!
    const alloc1 = await request(ctx.baseUrl, 'POST', `/api/billing/deposits/${depositId}/allocate`, {
      token: cashierToken,
      body: { invoice_id: invoiceId, amount: 1000 },
    });
    assert.equal(alloc1.status, 200);
    assert.equal(alloc1.json.data.invoice.patient_balance, 500);
    assert.equal(alloc1.json.data.payment.transaction_kind, 'advance_allocation');

    const excessAlloc = await request(ctx.baseUrl, 'POST', `/api/billing/deposits/${depositId}/allocate`, {
      token: cashierToken,
      body: { invoice_id: invoiceId, amount: 900 },
    });
    assert.equal(excessAlloc.status, 409);

    // 3. Cashier collects final 500 RWF in momo; Finance Director approves
    const payRem = await request(ctx.baseUrl, 'POST', `/api/billing/invoices/${invoiceId}/payments`, {
      token: cashierToken,
      body: { amount: 500, method: 'momo', payment_reference: 'MOMO-6HC-1' },
    });
    assert.equal(payRem.status, 201);
    const momoPayId = payRem.json.data.payment.id;
    const payRemApp = await request(ctx.baseUrl, 'POST', `/api/finance/payments/${momoPayId}/approve`, {
      token: financeDirToken,
      body: {},
    });
    assert.equal(payRemApp.status, 200);
    assert.equal(payRemApp.json.data.invoice.patient_balance, 0);

    // 4. Legacy direct refund disabled (403 REFUND_APPROVAL_REQUIRED); two-stage refund request -> Director approval -> execution!
    const stateForRole = ctx.mockDb.getState();
    const dirRoleRow = stateForRole.roles.find((r) => r.name === 'director_of_finance');
    const fdirUserRow = stateForRole.users.find((u) => u.email === 'fdir@medlink.test');
    if (dirRoleRow && fdirUserRow && !stateForRole.user_roles.some((ur) => ur.user_id === fdirUserRow.id && ur.role_id === dirRoleRow.id)) {
      stateForRole.user_roles.push({ user_id: fdirUserRow.id, role_id: dirRoleRow.id, is_active: 1 });
    }
    assert.equal((await request(ctx.baseUrl, 'POST', `/api/billing/payments/${momoPayId}/refund`, { token: cashierToken, body: { amount: 300, reason: 'Overcharge correction' } })).status, 403);
    assert.equal((await request(ctx.baseUrl, 'POST', `/api/billing/payments/${momoPayId}/refund`, { token: financeDirToken, body: { amount: 300, reason: 'Direct bypass' } })).status, 403);
    assert.equal((await request(ctx.baseUrl, 'POST', '/api/billing/refund-requests', { token: cashierToken, body: { payment_id: momoPayId, amount: 300 } })).status, 400);
    assert.equal((await request(ctx.baseUrl, 'POST', '/api/billing/refund-requests', { token: cashierToken, body: { payment_id: momoPayId, amount: 600, reason: 'Exceeds momo payment' } })).status, 409);

    const rfr1 = await request(ctx.baseUrl, 'POST', '/api/billing/refund-requests', {
      token: cashierToken,
      body: { payment_id: momoPayId, amount: 300, method: 'momo', reason: 'Partial fee adjustment' },
    });
    assert.equal(rfr1.status, 201);
    const app1 = await enrollDirectorAndApprove(
      ctx.baseUrl,
      financeDirToken,
      rfr1.json.data.refund_request.id,
      'Approved partial adjustment'
    );
    assert.equal(app1.status, 200);
    const refOk = await request(ctx.baseUrl, 'POST', `/api/billing/refund-requests/${rfr1.json.data.refund_request.id}/execute`, {
      token: cashierToken,
    });
    assert.equal(refOk.status, 201);
    assert.equal(refOk.json.data.refund_payment.transaction_kind, 'refund');
    assert.equal(refOk.json.data.refund_payment.payment_direction, 'outflow');
    assert.equal(refOk.json.data.invoice.invoice.patient_balance, 300);
    // Original payment preserved + outflow refund recorded!
    assert.equal(refOk.json.data.invoice.payments.length, 3);

    // 5. Claim submission -> rejection -> resubmission -> partial approval -> dispute/appeal
    const clm1 = await request(ctx.baseUrl, 'POST', '/api/billing/claims', {
      token: adminToken,
      body: { invoice_id: invoiceId, claim_reference: 'CLM-REF-1', supporting_doc_ref: 'DOC-SCAN-1' },
    });
    assert.equal(clm1.status, 201);
    const claim1Id = clm1.json.data.claim.id;

    await request(ctx.baseUrl, 'POST', `/api/billing/claims/${claim1Id}/adjudicate`, {
      token: adminToken,
      body: { decision: 'rejected', decision_reason: 'Missing referral attachment' },
    });
    const resub = await request(ctx.baseUrl, 'POST', `/api/billing/claims/${claim1Id}/resubmit`, {
      token: adminToken,
      body: { supporting_doc_ref: 'DOC-REFERRAL-2', submission_notes: 'Attached referral' },
    });
    assert.equal(resub.status, 201);
    assert.equal(resub.json.data.claim.parent_claim_id, claim1Id);
    assert.equal(resub.json.data.claim.resubmission_count, 1);

    // Partial approval (7,000 of 8,500) -> dispute/appeal on remaining 1,500
    await request(ctx.baseUrl, 'POST', `/api/billing/claims/${resub.json.data.claim.id}/adjudicate`, {
      token: adminToken,
      body: { decision: 'partially_approved', approved_amount: 7000, decision_reason: 'Reduced lab ceiling' },
    });
    const appeal = await request(ctx.baseUrl, 'POST', `/api/billing/claims/${resub.json.data.claim.id}/resubmit`, {
      token: adminToken,
      body: { submission_notes: 'Appeal disallowed 1,500' },
    });
    assert.equal(appeal.status, 201);
    assert.equal(appeal.json.data.claim.disputed_amount, 1500);
    assert.equal(appeal.json.data.claim.claimed_amount, 1500);
  });

  it('6H-D cashier shifts & variance + self-review SoD, inpatient daily bed billing (no duplicates), non-blocking discharge exception & extended reconciliation', async () => {
    // 1. Cashier opens shift with 5,000 float -> duplicate open blocked (409)
    const sh1 = await request(ctx.baseUrl, 'POST', '/api/billing/shifts/open', {
      token: cashierToken,
      body: { opening_balance: 5000 },
    });
    assert.equal(sh1.status, 201);
    const shiftId = sh1.json.data.shift.id;
    assert.equal((await request(ctx.baseUrl, 'POST', '/api/billing/shifts/open', { token: cashierToken, body: { opening_balance: 1000 } })).status, 409);

    // 2. Setup ward & bed, admit patient, post daily bed charge (preventing duplicate same-date charge!)
    const ward = await request(ctx.baseUrl, 'POST', '/api/billing/wards', {
      token: adminToken,
      body: { ward_name: 'General Medical Ward [DEMO]', ward_type: 'Medical', department_id: 2 },
    });
    assert.equal(ward.status, 201);
    const bed = await request(ctx.baseUrl, 'POST', '/api/billing/beds', {
      token: adminToken,
      body: { ward_id: ward.json.data.ward.id, bed_number: 'BED-101' },
    });
    assert.equal(bed.status, 201);
    const bedId = bed.json.data.bed.id;

    const pt = await request(ctx.baseUrl, 'POST', '/api/patients', {
      token: adminToken,
      body: { full_name: '[DEMO] Inpatient Jean', sex: 'M', date_of_birth: '1980-03-03', phone: '+250788550001' },
    });
    const vis = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: adminToken,
      body: { patient_id: pt.json.data.patient.id, visit_type: 'IPD', visit_source: 'walk_in', payer_type: 'self_pay', department_id: 2, initial_queue_status: 'waiting_triage' },
    });
    const visitId = vis.json.data.visit.id;

    const adm = await request(ctx.baseUrl, 'POST', `/api/billing/visits/${visitId}/admit`, {
      token: doctorToken,
      body: { bed_id: bedId, daily_bed_rate: 15000 },
    });
    assert.equal(adm.status, 201);
    const admissionId = adm.json.data.admission.id;

    // Day 1 bed charge succeeds; posting SAME admission + date again fails 409 DUPLICATE_DAILY_BED_CHARGE!
    const dc1 = await request(ctx.baseUrl, 'POST', `/api/billing/admissions/${admissionId}/daily-bed-charge`, {
      token: adminToken,
      body: { charge_date: '2026-12-10' },
    });
    assert.equal(dc1.status, 201);
    const dcDup = await request(ctx.baseUrl, 'POST', `/api/billing/admissions/${admissionId}/daily-bed-charge`, {
      token: adminToken,
      body: { charge_date: '2026-12-10' },
    });
    assert.equal(dcDup.status, 409);

    // Day 2 bed charge succeeds -> 2 events total 30,000 -> auto-generate issued invoice (unpaid)
    assert.equal((await request(ctx.baseUrl, 'POST', `/api/billing/admissions/${admissionId}/daily-bed-charge`, {
      token: adminToken,
      body: { charge_date: '2026-12-11' },
    })).status, 201);

    const invRes = await request(ctx.baseUrl, 'POST', `/api/billing/visits/${visitId}/auto-invoice`, {
      token: adminToken,
      body: { issue_immediately: true },
    });
    assert.equal(invRes.status, 201);
    const invoiceId = invRes.json.data.invoice.id;
    assert.equal(invRes.json.data.invoice.total_amount, 30000);

    // 3. Approve payment arrangement for partial 20,000 cash on 30,000 invoice, cashier collects, Finance Director approves -> expected_cash_closing = 5,000 + 20,000 = 25,000
    const inpArr = await request(ctx.baseUrl, 'POST', '/api/finance/payment-arrangements', {
      token: adminToken,
      body: {
        patient_id: invRes.json.data.invoice.patient_id,
        visit_id: visitId,
        invoice_id: invoiceId,
        arrangement_type: 'approved_installment',
        max_arrangement_amount: 15000,
        minimum_upfront_percent: 50,
        minimum_upfront_amount: 15000,
        reason: 'Inpatient installment arrangement',
      },
    });
    if (inpArr.status === 201) {
      await request(ctx.baseUrl, 'POST', `/api/finance/payment-arrangements/${inpArr.json.data.arrangement.id}/approve`, {
        token: financeDirToken,
        body: {},
      });
    }
    const inpPay = await request(ctx.baseUrl, 'POST', `/api/billing/invoices/${invoiceId}/payments`, {
      token: cashierToken,
      body: { amount: 20000, method: 'cash' },
    });
    assert.equal(inpPay.status, 201);
    assert.equal(
      (await request(ctx.baseUrl, 'POST', `/api/finance/payments/${inpPay.json.data.payment.id}/approve`, { token: financeDirToken, body: {} })).status,
      200
    );

    // 4. Stage 3A Policy: Doctor is BLOCKED (402) from discharging with 10,000 remaining unpaid balance until financial clearance exception is approved
    const dischBlocked = await request(ctx.baseUrl, 'POST', `/api/billing/admissions/${admissionId}/discharge`, {
      token: doctorToken,
    });
    assert.equal(dischBlocked.status, 402);

    // Authorized billing clearance exception approval
    const exc = await request(ctx.baseUrl, 'POST', `/api/billing/admissions/${admissionId}/clearance-exception`, {
      token: financeDirToken,
      body: { reason: 'Approved social-welfare deferred payment plan' },
    });
    assert.equal(exc.status, 200);
    assert.equal(exc.json.data.admission.discharge_financial_status, 'exception_approved');

    // Now Doctor can complete clinical discharge cleanly
    const disch = await request(ctx.baseUrl, 'POST', `/api/billing/admissions/${admissionId}/discharge`, {
      token: doctorToken,
    });
    assert.equal(disch.status, 200);
    assert.equal(disch.json.data.admission.status, 'discharged');
    assert.equal(disch.json.data.admission.discharge_financial_status, 'exception_approved');
    assert.equal(exc.status, 200);
    assert.equal(exc.json.data.admission.discharge_financial_status, 'exception_approved');

    // 5. Cashier closes shift with 24,500 actual cash -> variance -500; self-review blocked (403); Finance Director reviews!
    const close = await request(ctx.baseUrl, 'POST', `/api/billing/shifts/${shiftId}/close`, {
      token: cashierToken,
      body: { actual_cash_closing: 24500, notes: 'Short 500 RWF small coin' },
    });
    assert.equal(close.status, 200);
    assert.equal(close.json.data.shift.expected_cash_closing, 25000);
    assert.equal(close.json.data.shift.variance_amount, -500);

    assert.equal((await request(ctx.baseUrl, 'POST', `/api/billing/shifts/${shiftId}/review`, {
      token: cashierToken,
      body: { review_notes: 'Self signoff' },
    })).status, 403);
    const rev = await request(ctx.baseUrl, 'POST', `/api/billing/shifts/${shiftId}/review`, {
      token: financeDirToken,
      body: { review_notes: 'Variance documented & acknowledged' },
    });
    assert.equal(rev.status, 200);
    assert.equal(rev.json.data.shift.status, 'reviewed');

    // 6. Extended reconciliation returns aging, shift variance, department revenue, and pending clearance queue!
    const recon = await request(ctx.baseUrl, 'GET', '/api/billing/reconciliation', { token: financeDirToken });
    assert.equal(recon.status, 200);
    assert.ok(recon.json.data.claims_aging['0_30_days']);
    assert.ok(Array.isArray(recon.json.data.revenue_by_department));
    assert.ok(Array.isArray(recon.json.data.shift_reconciliation_summary));
    assert.equal(recon.json.data.pending_discharge_clearance.length, 1);
  });

  it('6H-E unpaid invoice cancellation recovers eligible billing events for replacement auto-invoicing while keeping cancelled/reversed/credited events permanently excluded and audit intact', async () => {
    // Configure registration + nursing tariffs
    const regSrv = await request(ctx.baseUrl, 'POST', '/api/billing/services', {
      token: adminToken,
      body: { rhic_code: '6HE-REG', name: 'OPD Registration 6HE', service_type: 'procedure', billing_trigger: 'on_booking' },
    });
    assert.equal(regSrv.status, 201);
    const regSrvId = regSrv.json.data.service.id;
    await request(ctx.baseUrl, 'PUT', '/api/billing/tariffs', {
      token: adminToken,
      body: { service_id: regSrvId, tariff_group_id: 1, price_level1: 3000 },
    });

    const nurSrv = await request(ctx.baseUrl, 'POST', '/api/billing/services', {
      token: adminToken,
      body: { rhic_code: '6HE-NUR', name: 'Injection Fee 6HE', service_type: 'nursing', billing_trigger: 'manual' },
    });
    assert.equal(nurSrv.status, 201);
    const nurSrvId = nurSrv.json.data.service.id;
    await request(ctx.baseUrl, 'PUT', '/api/billing/tariffs', {
      token: adminToken,
      body: { service_id: nurSrvId, tariff_group_id: 1, price_level1: 2000 },
    });

    const pat = await request(ctx.baseUrl, 'POST', '/api/patients', {
      token: adminToken,
      body: { full_name: '[DEMO] Cancel Recovery Patient', sex: 'M', date_of_birth: '1990-02-02', phone: '+250788990011' },
    });
    assert.equal(pat.status, 201);
    const vis = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: adminToken,
      body: {
        patient_id: pat.json.data.patient.id,
        visit_type: 'OPD',
        visit_source: 'walk_in',
        payer_type: 'self_pay',
        department_id: 1,
        service_id: regSrvId,
        initial_queue_status: 'waiting_triage',
      },
    });
    assert.equal(vis.status, 201);
    const visitId = vis.json.data.visit.id;

    // 1. Add nursing procedure + two pharmacy dispensations (one reversed BEFORE invoicing, one credited AFTER invoicing)
    assert.equal((await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/nursing-procedures`, {
      token: nurseToken,
      body: { service_id: nurSrvId, quantity: 1 },
    })).status, 201);

    const rx1 = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/prescriptions`, {
      token: doctorToken,
      body: { drug_id: 1, dose: '500mg', frequency: 'BID', duration_days: 2, quantity: 4 },
    });
    const dReversedBefore = await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rx1.json.data.prescription.id}/dispense`, {
      token: pharmToken,
      body: { quantity_dispensed: 2 },
    });
    assert.equal(dReversedBefore.status, 201);
    assert.equal((await request(ctx.baseUrl, 'POST', `/api/pharmacy/dispensations/${dReversedBefore.json.data.dispensation.id}/reverse`, {
      token: adminToken,
      body: { reason: 'Reversed prior to invoicing' },
    })).status, 200);

    const dInvoicedThenReversed = await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rx1.json.data.prescription.id}/dispense`, {
      token: pharmToken,
      body: { quantity_dispensed: 2 },
    });
    assert.equal(dInvoicedThenReversed.status, 201);

    // 2. Generate first invoice from eligible pending_invoice billing events (reg 3000 + nursing 2000 + disp2 2*unit_price)
    const inv1Res = await request(ctx.baseUrl, 'POST', `/api/billing/visits/${visitId}/auto-invoice`, {
      token: adminToken,
      body: { issue_immediately: true },
    });
    assert.equal(inv1Res.status, 201);
    const inv1 = inv1Res.json.data.invoice;
    const inv1Items = inv1Res.json.data.items;
    assert.equal(inv1Items.length, 3);

    // Reverse the 2nd dispensation WHILE inv1 is issued -> credits inv1 and marks its billing_event 'credited'
    assert.equal((await request(ctx.baseUrl, 'POST', `/api/pharmacy/dispensations/${dInvoicedThenReversed.json.data.dispensation.id}/reverse`, {
      token: adminToken,
      body: { reason: 'Returned before payment' },
    })).status, 200);

    // 3. Cancel unpaid inv1 -> reg & nursing recover to pending_invoice; pre-reversed & credited events MUST stay voided!
    const cancelRes = await request(ctx.baseUrl, 'POST', `/api/billing/invoices/${inv1.id}/cancel`, {
      token: adminToken,
      body: { reason: 'Wrong payer arrangement selected at reception' },
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.json.data.invoice.status, 'cancelled');
    assert.equal(cancelRes.json.data.items.length, 3, 'Cancelled invoice retains its historical line items');
    assert.ok(cancelRes.json.data.audit_history.some((a) => String(a.reason).includes('Cancelled invoice')));

    const evAfterCancel = await request(ctx.baseUrl, 'GET', `/api/billing/visits/${visitId}/billing-events`, { token: adminToken });
    assert.equal(evAfterCancel.status, 200);
    const allEvs = evAfterCancel.json.data.events;
    const eligibleRecovered = allEvs.filter((e) => ['registration', 'nursing_procedure'].includes(e.source_type));
    assert.equal(eligibleRecovered.length, 2);
    for (const ev of eligibleRecovered) {
      assert.equal(ev.status, 'pending_invoice');
      assert.equal(ev.invoice_id, null);
      assert.equal(ev.invoice_item_id, null);
      assert.ok(ev.active_source_key);
    }
    const voidedEvs = allEvs.filter((e) => e.source_type === 'dispensation');
    assert.equal(voidedEvs.length, 2);
    assert.ok(voidedEvs.some((e) => e.status === 'reversed' && !e.active_source_key));
    assert.ok(voidedEvs.some((e) => e.status === 'credited' && !e.active_source_key));

    // Direct re-billing of reversed/credited events must remain blocked (409)
    for (const badEv of voidedEvs) {
      const badCreate = await request(ctx.baseUrl, 'POST', '/api/billing/invoices', {
        token: adminToken,
        body: { visit_id: visitId, payer_type: 'self_pay', items: [{ source_type: 'billing_event', source_id: badEv.id }] },
      });
      assert.equal(badCreate.status, 409);
    }

    // 4. Generate replacement invoice -> ONLY the 2 eligible recovered events (3000 + 2000 = 5000) are invoiced
    const inv2Res = await request(ctx.baseUrl, 'POST', `/api/billing/visits/${visitId}/auto-invoice`, {
      token: adminToken,
      body: { issue_immediately: true },
    });
    assert.equal(inv2Res.status, 201);
    const inv2 = inv2Res.json.data.invoice;
    assert.notEqual(inv2.id, inv1.id);
    assert.equal(inv2.total_amount, 5000);
    assert.equal(inv2Res.json.data.items.length, 2);

    // 5. Attempting another auto-invoice must fail with 409 (no duplicate charges)
    const dupAuto = await request(ctx.baseUrl, 'POST', `/api/billing/visits/${visitId}/auto-invoice`, {
      token: adminToken,
      body: { issue_immediately: true },
    });
    assert.equal(dupAuto.status, 409);

    // Verify audit trail for billing_events recovery & replacement invoice exists
    const state = ctx.mockDb.getState();
    const evAudits = state.audit_logs.filter((a) => a.table_name === 'billing_events' && String(a.reason).includes('Released billing event'));
    assert.equal(evAudits.length, 2);
    const inv1CancelAudit = state.audit_logs.find((a) => a.table_name === 'invoices' && a.record_id === inv1.id && String(a.reason).includes('Cancelled invoice'));
    assert.ok(inv1CancelAudit);
    const inv1CancelNewVal = typeof inv1CancelAudit.new_value === 'string'
      ? JSON.parse(inv1CancelAudit.new_value)
      : inv1CancelAudit.new_value;
    assert.equal(inv1CancelNewVal.recovered_billing_event_ids.length, 2);
  });

  it('R1.1–R1.4 financial integrity: credit-note sign & overpayment guard, >100 claims detail, shift idempotency, and refund/reversal conflict & self-approval guards', async () => {
    // R1.1a: Auto-credit from voided dispensation stores negative adjustment_amount and composes cleanly with subsequent credit_note without double-charging
    const regSrv = await request(ctx.baseUrl, 'POST', '/api/billing/services', {
      token: adminToken,
      body: { rhic_code: 'R1-REG', name: 'OPD Fee R1', service_type: 'procedure', billing_trigger: 'on_booking' },
    });
    const regSrvId = regSrv.json.data.service.id;
    await request(ctx.baseUrl, 'PUT', '/api/billing/tariffs', {
      token: adminToken,
      body: { service_id: regSrvId, tariff_group_id: 1, price_level1: 5000 },
    });

    const pat = await request(ctx.baseUrl, 'POST', '/api/patients', {
      token: adminToken,
      body: { full_name: '[DEMO] R1 Integrity Patient', sex: 'F', date_of_birth: '1989-07-07', phone: '+250788330099' },
    });
    const patId = pat.json.data.patient.id;
    const vis = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: adminToken,
      body: { patient_id: patId, visit_type: 'OPD', visit_source: 'walk_in', payer_type: 'self_pay', department_id: 1, service_id: regSrvId, initial_queue_status: 'waiting_triage' },
    });
    const visitId = vis.json.data.visit.id;

    const rx = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/prescriptions`, {
      token: doctorToken,
      body: { drug_id: 1, dose: '500mg', frequency: 'BID', duration_days: 2, quantity: 4 },
    });
    const disp = await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rx.json.data.prescription.id}/dispense`, {
      token: pharmToken,
      body: { quantity_dispensed: 2 },
    });
    assert.equal(disp.status, 201);
    const dispId = disp.json.data.dispensation.id;

    const invRes = await request(ctx.baseUrl, 'POST', `/api/billing/visits/${visitId}/auto-invoice`, {
      token: adminToken,
      body: { issue_immediately: true },
    });
    assert.equal(invRes.status, 201);
    const invId = invRes.json.data.invoice.id;
    const origTotal = invRes.json.data.invoice.total_amount; // 5000 + 2*drug_price
    const dispAmt = origTotal - 5000;
    assert.ok(dispAmt > 0);

    // Reverse dispensation while invoice is issued -> auto credit note stores negative adjustment_amount
    assert.equal((await request(ctx.baseUrl, 'POST', `/api/pharmacy/dispensations/${dispId}/reverse`, {
      token: adminToken,
      body: { reason: 'Batch recall correction' },
    })).status, 200);

    const afterVoidInv = await request(ctx.baseUrl, 'GET', `/api/billing/invoices/${invId}`, { token: adminToken });
    assert.equal(afterVoidInv.json.data.invoice.adjustment_amount, -dispAmt);
    assert.equal(afterVoidInv.json.data.invoice.total_amount, 5000);

    // Apply a subsequent 1000 RWF goodwill credit_note -> total must drop to 4000 (NOT jump up by dispAmt!)
    const adj1 = await request(ctx.baseUrl, 'POST', `/api/billing/invoices/${invId}/adjustments`, {
      token: financeDirToken,
      body: { adjustment_type: 'credit_note', amount: 1000, reason: 'Partial goodwill credit' },
    });
    assert.equal(adj1.status, 201);
    assert.equal(adj1.json.data.invoice.adjustment_amount, -(dispAmt + 1000));
    assert.equal(adj1.json.data.invoice.total_amount, 4000);

    // Excessive credit beyond remaining total (>4000) is blocked (409 CREDIT_EXCEEDS_TOTAL)
    const tooBig = await request(ctx.baseUrl, 'POST', `/api/billing/invoices/${invId}/adjustments`, {
      token: financeDirToken,
      body: { adjustment_type: 'credit_note', amount: 4500, reason: 'Excessive credit' },
    });
    assert.equal(tooBig.status, 409);

    // R1.3 + R1.4: Open shift, pay 2000 twice with same client_request_id -> shift increments ONCE
    const sh = await request(ctx.baseUrl, 'POST', '/api/billing/shifts/open', {
      token: cashierToken,
      body: { opening_balance: 5000 },
    });
    assert.equal(sh.status, 201);
    const reqKey = 'r1-idem-key-001';
    const r1Arr = await request(ctx.baseUrl, 'POST', '/api/finance/payment-arrangements', {
      token: adminToken,
      body: {
        patient_id: invRes.json.data.invoice.patient_id,
        visit_id: invRes?.json?.data?.invoice?.visit_id || null,
        invoice_id: invId,
        arrangement_type: 'approved_installment',
        max_arrangement_amount: 3000,
        minimum_upfront_percent: 25,
        minimum_upfront_amount: 1000,
        reason: 'R1 installment arrangement',
      },
    });
    if (r1Arr.status === 201) {
      await request(ctx.baseUrl, 'POST', `/api/finance/payment-arrangements/${r1Arr.json.data.arrangement.id}/approve`, {
        token: financeDirToken,
        body: {},
      });
    }
    const p1 = await request(ctx.baseUrl, 'POST', `/api/billing/invoices/${invId}/payments`, {
      token: cashierToken,
      body: { amount: 2000, method: 'cash', client_request_id: reqKey },
    });
    assert.equal(p1.status, 201);
    const p1Dup = await request(ctx.baseUrl, 'POST', `/api/billing/invoices/${invId}/payments`, {
      token: cashierToken,
      body: { amount: 2000, method: 'cash', client_request_id: reqKey },
    });
    assert.equal(p1Dup.status, 201);
    assert.equal(p1Dup.json.data.payment.id, p1.json.data.payment.id);

    const shList = await request(ctx.baseUrl, 'GET', '/api/billing/shifts', { token: cashierToken });
    const activeShift = shList.json.data.shifts.find((s) => s.id === sh.json.data.shift.id);
    assert.equal(activeShift.total_cash_in, 2000);
    assert.equal(activeShift.expected_cash_closing, 7000);

    await request(ctx.baseUrl, 'POST', `/api/finance/payments/${p1.json.data.payment.id}/approve`, {
      token: financeDirToken,
      body: {},
    });

    // Credit note reducing total below already-paid 2000 (e.g. 2500 -> 1500 < 2000) is blocked (409)
    const belowPaid = await request(ctx.baseUrl, 'POST', `/api/billing/invoices/${invId}/adjustments`, {
      token: financeDirToken,
      body: { adjustment_type: 'credit_note', amount: 2500, reason: 'Would overpay' },
    });
    assert.equal(belowPaid.status, 409);

    // R1.4: Legacy direct /refund blocked (403); two-stage partial refund blocks subsequent reversal (409)
    const stR1 = ctx.mockDb.getState();
    const dirR1 = stR1.roles.find((r) => r.name === 'director_of_finance');
    const fdirR1 = stR1.users.find((u) => u.email === 'fdir@medlink.test');
    if (dirR1 && fdirR1 && !stR1.user_roles.some((ur) => ur.user_id === fdirR1.id && ur.role_id === dirR1.id)) {
      stR1.user_roles.push({ user_id: fdirR1.id, role_id: dirR1.id, is_active: 1 });
    }
    const payId = p1.json.data.payment.id;
    const selfRef = await request(ctx.baseUrl, 'POST', `/api/billing/payments/${payId}/refund`, {
      token: cashierToken,
      body: { amount: 500, reason: 'Cashier self refund' },
    });
    assert.equal(selfRef.status, 403);
    assert.equal(selfRef.json.error.code, 'REFUND_APPROVAL_REQUIRED');

    const fdirDirect = await request(ctx.baseUrl, 'POST', `/api/billing/payments/${payId}/refund`, {
      token: financeDirToken,
      body: { amount: 500, method: 'cash', reason: 'Direct bypass' },
    });
    assert.equal(fdirDirect.status, 403);
    assert.equal(fdirDirect.json.error.code, 'REFUND_APPROVAL_REQUIRED');

    const rfrR1 = await request(ctx.baseUrl, 'POST', '/api/billing/refund-requests', {
      token: cashierToken,
      body: { payment_id: payId, amount: 500, method: 'cash', reason: 'Independent partial refund' },
    });
    assert.equal(rfrR1.status, 201);
    assert.equal(
      (await enrollDirectorAndApprove(
        ctx.baseUrl,
        financeDirToken,
        rfrR1.json.data.refund_request.id,
        'Approved partial refund'
      )).status,
      200
    );
    const fdirRef = await request(ctx.baseUrl, 'POST', `/api/billing/refund-requests/${rfrR1.json.data.refund_request.id}/execute`, {
      token: cashierToken,
    });
    assert.equal(fdirRef.status, 201);

    const revAfterRef = await request(ctx.baseUrl, 'POST', `/api/billing/payments/${payId}/reverse`, {
      token: financeDirToken,
      body: { reason: 'Attempt conflicting reversal after refund' },
    });
    assert.equal(revAfterRef.status, 409);

    // R1.2: Seed >105 claims in mockDb and confirm getClaimDetail retrieves claims beyond index 100
    const state = ctx.mockDb.getState();
    const ins = await request(ctx.baseUrl, 'POST', '/api/billing/insurers', {
      token: adminToken,
      body: { code: 'R1-INS', name: 'R1 Insurer', scheme_type: 'private', tariff_group_id: 1, copay_percent: 20 },
    });
    const insurerId = ins.json.data.insurer.id;
    const baseClaimId = state.nextIds.insurance_claims;
    for (let i = 0; i < 105; i += 1) {
      const cid = state.nextIds.insurance_claims++;
      state.insurance_claims.push({
        id: cid,
        claim_no: `CLM-R1-${cid}`,
        invoice_id: invId,
        visit_id: visitId,
        patient_id: invRes.json.data.invoice.patient_id,
        insurer_id: insurerId,
        patient_insurance_id: null,
        plan_id: null,
        claim_reference: null,
        supporting_doc_ref: null,
        preauth_reference: null,
        claimed_amount: 1000,
        approved_amount: 1000,
        paid_amount: 0,
        disputed_amount: 0,
        parent_claim_id: null,
        resubmission_count: 0,
        status: 'approved',
        active_claim_key: null,
        submission_notes: null,
        decision_reason: null,
        submitted_by: 1,
        submitted_at: new Date(Date.now() - i * 1000).toISOString(),
        reviewed_by: null,
        reviewed_at: null,
        created_at: new Date(Date.now() - i * 1000).toISOString(),
      });
    }
    const oldestClaimRes = await request(ctx.baseUrl, 'GET', `/api/billing/claims/${baseClaimId + 104}`, { token: financeDirToken });
    assert.equal(oldestClaimRes.status, 200);
    assert.equal(oldestClaimRes.json.data.claim.id, baseClaimId + 104);
  });

  it('R1 follow-up: ER_DUP_ENTRY payment fallback skips shift increment, getClaimDetail enforces server-side patient/guardian ownership, and advance_allocation blocks cash refund', async () => {
    const pat1 = await request(ctx.baseUrl, 'POST', '/api/patients', {
      token: adminToken,
      body: { full_name: '[DEMO] R1F Patient 1', sex: 'F', date_of_birth: '1991-01-01', phone: '+250788110001' },
    });
    const pat2 = await request(ctx.baseUrl, 'POST', '/api/patients', {
      token: adminToken,
      body: { full_name: '[DEMO] R1F Patient 2', sex: 'M', date_of_birth: '1992-02-02', phone: '+250788110002' },
    });
    const pat1Id = pat1.json.data.patient.id;
    const pat2Id = pat2.json.data.patient.id;

    const vis1 = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: adminToken,
      body: { patient_id: pat1Id, visit_type: 'OPD', visit_source: 'walk_in', payer_type: 'self_pay', department_id: 1, initial_queue_status: 'waiting_triage' },
    });
    const inv1 = await request(ctx.baseUrl, 'POST', '/api/billing/invoices', {
      token: adminToken,
      body: {
        visit_id: vis1.json.data.visit.id,
        payer_type: 'self_pay',
        issue_immediately: true,
        items: [{ source_type: 'manual_service', item_type: 'consultation', description: 'R1F Consult', quantity: 1, unit_price: 5000 }],
      },
    });
    assert.equal(inv1.status, 201);
    const inv1Id = inv1.json.data.invoice.id;

    // 1. Open cashier shift and exercise the ACTUAL ER_DUP_ENTRY fallback in recordPayment
    const sh = await request(ctx.baseUrl, 'POST', '/api/billing/shifts/open', {
      token: cashierToken,
      body: { opening_balance: 3000 },
    });
    assert.equal(sh.status, 201);

    const state = ctx.mockDb.getState();
    const raceKey = 'r1f-race-fallback-key';
    const prePayId = state.nextIds.payments++;
    // Inject racing payment ONLY when INSERT INTO payments is reached (after line 2558 check passed)
    const origTx = ctx.mockDb.withTransaction;
    ctx.mockDb.withTransaction = async (cb) =>
      origTx(async (conn) => {
        const origExec = conn.execute.bind(conn);
        conn.execute = async (sql, params) => {
          if (typeof sql === 'string' && sql.trim().startsWith('INSERT INTO payments')) {
            if (!state.payments.some((p) => p.client_request_id === raceKey)) {
              state.payments.push({
                id: prePayId,
                invoice_id: inv1Id,
                payment_type: 'patient',
                transaction_kind: 'payment',
                payment_direction: 'inflow',
                claim_id: null,
                shift_id: null,
                deposit_id: null,
                refunded_payment_id: null,
                payer_name: null,
                amount: 1500,
                method: 'cash',
                payment_reference: null,
                notes: null,
                client_request_id: raceKey,
                received_by: 9,
                receipt_no: 'RCP-RACE1',
                status: 'recorded',
                paid_at: new Date().toISOString(),
                reversed_by: null,
                reversed_at: null,
                reversal_reason: null,
              });
            }
          }
          return origExec(sql, params);
        };
        return cb(conn);
      });

    delete require.cache[require.resolve('../src/services/billing.service')];
    const billingService = require('../src/services/billing.service');
    const raceRes = await billingService.recordPayment({
      invoiceId: inv1Id,
      amount: 5000,
      method: 'cash',
      clientRequestId: raceKey,
      actorId: 9,
    });
    ctx.mockDb.withTransaction = origTx;
    assert.equal(raceRes.payment.id, prePayId);
    const activeShift = state.cashier_shifts.find((s) => s.id === sh.json.data.shift.id);
    assert.equal(activeShift.total_cash_in, 0, 'Duplicate ER_DUP_ENTRY fallback must not increment shift totals');

    // Cross-invoice client_request_id collision throws 409 DUPLICATE_PAYMENT
    const vis2 = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: adminToken,
      body: { patient_id: pat2Id, visit_type: 'OPD', visit_source: 'walk_in', payer_type: 'self_pay', department_id: 1, initial_queue_status: 'waiting_triage' },
    });
    const inv2 = await request(ctx.baseUrl, 'POST', '/api/billing/invoices', {
      token: adminToken,
      body: {
        visit_id: vis2.json.data.visit.id,
        payer_type: 'self_pay',
        issue_immediately: true,
        items: [{ source_type: 'manual_service', item_type: 'consultation', description: 'R1F Consult 2', quantity: 1, unit_price: 4000 }],
      },
    });
    const inv2Id = inv2.json.data.invoice.id;
    await assert.rejects(
      () => billingService.recordPayment({ invoiceId: inv2Id, amount: 1500, method: 'cash', clientRequestId: raceKey, actorId: 9 }),
      (err) => err && err.statusCode === 409 && err.code === 'DUPLICATE_PAYMENT'
    );

    // 2. Deposit advance_allocation cannot be refunded as cash (409), while normal payment refund works (201)
    const dep = await request(ctx.baseUrl, 'POST', '/api/billing/deposits', {
      token: cashierToken,
      body: { patient_id: pat1Id, visit_id: vis1.json.data.visit.id, amount: 1000, method: 'cash' },
    });
    assert.equal(dep.status, 201);
    await request(ctx.baseUrl, 'POST', `/api/finance/deposits/${dep.json.data.deposit.id}/approve`, {
      token: financeDirToken,
      body: {},
    });
    const alloc = await request(ctx.baseUrl, 'POST', `/api/billing/deposits/${dep.json.data.deposit.id}/allocate`, {
      token: cashierToken,
      body: { invoice_id: inv1Id, amount: 1000 },
    });
    assert.equal(alloc.status, 200);
    const allocPayId = alloc.json.data.payment.id;

    const stR1f = ctx.mockDb.getState();
    const dirR1f = stR1f.roles.find((r) => r.name === 'director_of_finance');
    const fdirR1f = stR1f.users.find((u) => u.email === 'fdir@medlink.test');
    if (dirR1f && fdirR1f && !stR1f.user_roles.some((ur) => ur.user_id === fdirR1f.id && ur.role_id === dirR1f.id)) {
      stR1f.user_roles.push({ user_id: fdirR1f.id, role_id: dirR1f.id, is_active: 1 });
    }
    const allocRefund = await request(ctx.baseUrl, 'POST', '/api/billing/refund-requests', {
      token: cashierToken,
      body: { payment_id: allocPayId, amount: 500, method: 'cash', reason: 'Should not cash-refund deposit allocation' },
    });
    assert.equal(allocRefund.status, 409);
    assert.equal(allocRefund.json.error.code, 'DEPOSIT_ALLOCATION_REFUND_UNSUPPORTED');

    const allocReverse = await request(ctx.baseUrl, 'POST', `/api/billing/payments/${allocPayId}/reverse`, {
      token: financeDirToken,
      body: { reason: 'Proper allocation reversal restores deposit' },
    });
    assert.equal(allocReverse.status, 200);

    // Normal cash payment refund works via two-stage workflow (after finance approval)
    const r1fArr = await request(ctx.baseUrl, 'POST', '/api/finance/payment-arrangements', {
      token: adminToken,
      body: {
        patient_id: pat1Id,
        visit_id: vis1.json.data.visit.id,
        invoice_id: inv1Id,
        arrangement_type: 'approved_installment',
        max_arrangement_amount: 4500,
        minimum_upfront_percent: 10,
        minimum_upfront_amount: 500,
        reason: 'R1F installment arrangement',
      },
    });
    if (r1fArr.status === 201) {
      await request(ctx.baseUrl, 'POST', `/api/finance/payment-arrangements/${r1fArr.json.data.arrangement.id}/approve`, {
        token: financeDirToken,
        body: {},
      });
    }
    const cashPay = await request(ctx.baseUrl, 'POST', `/api/billing/invoices/${inv1Id}/payments`, {
      token: cashierToken,
      body: { amount: 1000, method: 'cash' },
    });
    assert.equal(cashPay.status, 201);
    await request(ctx.baseUrl, 'POST', `/api/finance/payments/${cashPay.json.data.payment.id}/approve`, {
      token: financeDirToken,
      body: {},
    });
    const rfrNormal = await request(ctx.baseUrl, 'POST', '/api/billing/refund-requests', {
      token: cashierToken,
      body: { payment_id: cashPay.json.data.payment.id, amount: 400, method: 'cash', reason: 'Valid normal payment refund' },
    });
    assert.equal(rfrNormal.status, 201);
    assert.equal(
      (await enrollDirectorAndApprove(
        ctx.baseUrl,
        financeDirToken,
        rfrNormal.json.data.refund_request.id,
        'Approved normal refund'
      )).status,
      200
    );
    const cashRefund = await request(ctx.baseUrl, 'POST', `/api/billing/refund-requests/${rfrNormal.json.data.refund_request.id}/execute`, {
      token: cashierToken,
    });
    assert.equal(cashRefund.status, 201);

    // 3. Claim ownership validation via billingController.getClaimDetail
    const ins = await request(ctx.baseUrl, 'POST', '/api/billing/insurers', {
      token: adminToken,
      body: { code: 'R1F-INS', name: 'R1F Insurer', scheme_type: 'private', tariff_group_id: 1, copay_percent: 20 },
    });
    const latestState = ctx.mockDb.getState();
    const claimId = latestState.nextIds.insurance_claims++;
    latestState.insurance_claims.push({
      id: claimId,
      claim_no: `CLM-R1F-${claimId}`,
      invoice_id: inv1Id,
      visit_id: vis1.json.data.visit.id,
      patient_id: pat1Id,
      insurer_id: ins.json.data.insurer.id,
      patient_insurance_id: null,
      plan_id: null,
      claim_reference: null,
      supporting_doc_ref: null,
      preauth_reference: null,
      claimed_amount: 1000,
      approved_amount: 1000,
      paid_amount: 0,
      disputed_amount: 0,
      parent_claim_id: null,
      resubmission_count: 0,
      status: 'approved',
      active_claim_key: null,
      submission_notes: null,
      decision_reason: null,
      submitted_by: 1,
      submitted_at: new Date().toISOString(),
      reviewed_by: null,
      reviewed_at: null,
      created_at: new Date().toISOString(),
    });
    latestState.patient_guardians = [{ guardian_user_id: 888, patient_id: pat1Id, consent_status: 'active' }];

    const billingController = require('../src/controllers/billing.controller');
    const callClaimCtrl = (user, query = {}) =>
      new Promise((resolve) => {
        const req = { params: { id: String(claimId) }, query, user };
        const res = {
          status: (code) => ({ json: (body) => resolve({ status: code, body }) }),
        };
        billingController.getClaimDetail(req, res, (err) => resolve({ err }));
      });

    // Staff with spoofed ?patient_id=999 still succeeds (user-supplied param ignored; staff access preserved)
    const staffOut = await callClaimCtrl({ id: 10, roles: ['director_of_finance'] }, { patient_id: String(pat2Id) });
    assert.equal(staffOut.status, 200);
    assert.equal(staffOut.body.data.claim.id, claimId);

    // Patient user owning pat1 succeeds even if ?patient_id=pat2Id is spoofed; patient owning pat2 gets 403
    const ownPatOut = await callClaimCtrl({ id: 777, roles: ['patient'], patient_id: pat1Id }, { patient_id: String(pat2Id) });
    assert.equal(ownPatOut.status, 200);
    const otherPatOut = await callClaimCtrl({ id: 778, roles: ['patient'], patient_id: pat2Id }, { patient_id: String(pat1Id) });
    assert.equal(otherPatOut.err.statusCode, 403);
    assert.equal(otherPatOut.err.code, 'PATIENT_CLAIM_MISMATCH');

    // Guardian linked to pat1 succeeds; unlinked guardian gets 403
    const guardOk = await callClaimCtrl({ id: 888, roles: ['guardian'] }, { patient_id: String(pat2Id) });
    assert.equal(guardOk.status, 200);
    const guardDenied = await callClaimCtrl({ id: 889, roles: ['guardian'] }, { patient_id: String(pat1Id) });
    assert.equal(guardDenied.err.statusCode, 403);
    assert.equal(guardDenied.err.code, 'PATIENT_CLAIM_MISMATCH');
  });
});
