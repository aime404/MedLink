const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const app = require('../src/app');
const env = require('../src/config/env');
const { pool } = require('../src/config/db');

function makeToken(userId, email, roleName, jti) {
  return jwt.sign(
    { sub: userId, email, role: roleName, jti, tv: 1 },
    env.jwt.secret,
    { expiresIn: '2h', issuer: 'medlink-api', audience: 'medlink-clients' }
  );
}

async function request(baseUrl, method, pathUrl, { token = null, body = null } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== null) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${pathUrl}`, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

test('MEDLINK Stage P5 — Six-Portal End-to-End Integration & Security Validation (medlink_test)', async () => {
  const [[dbRow]] = await pool.execute('SELECT DATABASE() AS db');
  assert.equal(dbRow.db, 'medlink_test', 'Tests MUST run exclusively against medlink_test');

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const suffix = Date.now();
  const shortSuffix = String(suffix).slice(-8);
  const hash = bcrypt.hashSync('Password123!', 4);
  const apptDate = new Date(Date.now() + 86400000).toISOString().slice(0, 10);

  const createdFacilityIds = [];
  const createdDeptIds = [];
  const createdWardIds = [];
  const createdBedIds = [];
  const createdServiceIds = [];
  const createdDrugIds = [];
  const createdUserIds = [];
  const createdPatientIds = [];
  const createdApptIds = [];
  const createdVisitIds = [];
  const createdAdmissionIds = [];
  const createdConsultIds = [];
  const createdOrderIds = [];
  const createdRxIds = [];
  const createdDocumentIds = [];

  try {
    // 1. Setup Facilities A & B, Departments, Ward, Bed, Services, Service Prices, Drug
    const [fA] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`P5-A-${suffix}`, `StageP5 Facility A ${suffix}`]
    );
    const [fB] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`P5-B-${suffix}`, `StageP5 Facility B ${suffix}`]
    );
    const facA = fA.insertId;
    const facB = fB.insertId;
    createdFacilityIds.push(facA, facB);

    const [dA] = await pool.execute(
      `INSERT INTO departments (name, facility_id, is_active) VALUES (?, ?, 1)`,
      [`P5 OPD Dept ${suffix}`, facA]
    );
    const deptA = dA.insertId;
    createdDeptIds.push(deptA);

    const [wA] = await pool.execute(
      `INSERT INTO wards (ward_name, ward_type, facility_id, is_active) VALUES (?, 'general', ?, 1)`,
      [`P5 Ward A ${suffix}`, facA]
    );
    const wardA = wA.insertId;
    createdWardIds.push(wardA);

    const [bA] = await pool.execute(
      `INSERT INTO beds (ward_id, bed_number, status, facility_id) VALUES (?, ?, 'available', ?)`,
      [wardA, `P5B-${shortSuffix}`, facA]
    );
    const bedA = bA.insertId;
    createdBedIds.push(bedA);

    const [sCon] = await pool.execute(
      `INSERT INTO services (rhic_code, name, service_type, is_active, facility_id) VALUES (?, ?, 'consultation', 1, ?)`,
      [`P5-CON-${suffix}`, `P5 Consultation ${suffix}`, facA]
    );
    const [sImg] = await pool.execute(
      `INSERT INTO services (rhic_code, name, service_type, is_active, facility_id) VALUES (?, ?, 'imaging', 1, ?)`,
      [`P5-IMG-${suffix}`, `P5 Chest X-Ray ${suffix}`, facA]
    );
    const svcCon = sCon.insertId;
    const svcImg = sImg.insertId;
    createdServiceIds.push(svcCon, svcImg);

    await pool.execute(
      `INSERT INTO service_prices (service_id, tariff_group_id, price_level1, price_level2, price_level3, facility_id, is_active)
       VALUES (?, 1, 5000.00, 5000.00, 5000.00, ?, 1), (?, 1, 15000.00, 15000.00, 15000.00, ?, 1)`,
      [svcCon, facA, svcImg, facA]
    );

    const [drRes] = await pool.execute(
      `INSERT INTO drugs (code, name, unit, unit_price, stock_qty, is_active) VALUES (?, ?, 'tablet', 200.00, 40, 1)`,
      [`P5-DRG-${suffix}`, `P5 Amoxicillin ${suffix}`]
    );
    const drugId = drRes.insertId;
    createdDrugIds.push(drugId);

    // 2. Create Users across all 6 portals + Facility B attacker
    const [roleRows] = await pool.execute(
      `SELECT id, name FROM roles WHERE name IN ('receptionist', 'patient', 'nurse', 'doctor', 'imaging', 'pharmacist', 'ward_staff')`
    );
    const roleMap = Object.fromEntries(roleRows.map((r) => [r.name, r.id]));

    async function createUser(prefix, roleName, userType, assignments) {
      const email = `${prefix}_${suffix}@medlink.test`;
      const primaryFac = assignments[0]?.facilityId || null;
      const [uRes] = await pool.execute(
        `INSERT INTO users (full_name, email, password_hash, primary_facility_id, is_active, account_status, user_type)
         VALUES (?, ?, ?, ?, 1, 'active', ?)`,
        [`${prefix} ${suffix}`, email, hash, primaryFac, userType]
      );
      const uid = uRes.insertId;
      createdUserIds.push(uid);
      for (const a of assignments) {
        await pool.execute(
          `INSERT INTO user_roles (user_id, role_id, facility_id, department_id, scope_type, is_active)
           VALUES (?, ?, ?, ?, ?, 1)`,
          [uid, roleMap[roleName], a.facilityId ?? null, a.departmentId ?? null, a.scopeType]
        );
      }
      const jti = crypto.randomUUID();
      await pool.execute(
        `INSERT INTO user_sessions (jti, user_id, last_activity_at, idle_expires_at, absolute_expires_at, status)
         VALUES (?, ?, NOW(), DATE_ADD(NOW(), INTERVAL 2 HOUR), DATE_ADD(NOW(), INTERVAL 8 HOUR), 'active')`,
        [jti, uid]
      );
      return { id: uid, email, token: makeToken(uid, email, roleName, jti) };
    }

    const recA = await createUser('p5_rec_a', 'receptionist', 'staff', [{ facilityId: facA, scopeType: 'facility' }]);
    const nurseA = await createUser('p5_nurse_a', 'nurse', 'staff', [{ facilityId: facA, scopeType: 'facility' }]);
    const docA = await createUser('p5_doc_a', 'doctor', 'staff', [{ facilityId: facA, scopeType: 'facility' }]);
    const imgA = await createUser('p5_img_a', 'imaging', 'staff', [{ facilityId: facA, scopeType: 'facility' }]);
    const pharmA = await createUser('p5_pharm_a', 'pharmacist', 'staff', [{ facilityId: facA, scopeType: 'facility' }]);
    const wardAUser = await createUser('p5_ward_a', 'ward_staff', 'staff', [{ facilityId: facA, scopeType: 'facility' }]);
    const docB = await createUser('p5_doc_b', 'doctor', 'staff', [{ facilityId: facB, scopeType: 'facility' }]);
    const patUser1 = await createUser('p5_pat_1', 'patient', 'patient', [{ facilityId: null, scopeType: 'unassigned' }]);
    const patUser2 = await createUser('p5_pat_2', 'patient', 'patient', [{ facilityId: null, scopeType: 'unassigned' }]);

    // ==================== WORKFLOW A: OUTPATIENT SIX-PORTAL E2E ====================
    // 1) Receptionist registers patient + activates portal account + books appointment + checks in
    const regRes = await request(baseUrl, 'POST', '/api/patients', {
      token: recA.token,
      body: {
        full_name: `P5 Outpatient ${suffix}`,
        sex: 'F',
        date_of_birth: '1994-08-15',
        phone: `07886${shortSuffix.slice(-5)}`,
        allergies: 'Penicillin allergy',
        registered_facility_id: facA,
      },
    });
    assert.equal(regRes.status, 201, `Patient registration failed: ${regRes.text}`);
    const pat1 = regRes.json.data.patient.id;
    createdPatientIds.push(pat1);

    // Link patient 1 to portal user 1, and create unrelated patient 2 in Facility B
    await pool.execute(
      `INSERT INTO patient_portal_accounts (user_id, patient_id, verification_method, verified_by, verified_at, is_active)
       VALUES (?, ?, 'staff_kyc', ?, NOW(), 1)`,
      [patUser1.id, pat1, recA.id]
    );
    const [p2Res] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, date_of_birth, sex, phone, registered_facility_id)
       VALUES (?, ?, '1990-01-01', 'M', '0788990011', ?)`,
      [`P5B-${shortSuffix}`, `P5 FacB Patient ${suffix}`, facB]
    );
    const pat2 = p2Res.insertId;
    createdPatientIds.push(pat2);
    await pool.execute(
      `INSERT INTO patient_portal_accounts (user_id, patient_id, verification_method, verified_by, verified_at, is_active)
       VALUES (?, ?, 'staff_kyc', ?, NOW(), 1)`,
      [patUser2.id, pat2, recA.id]
    );

    const apptRes = await request(baseUrl, 'POST', '/api/appointments', {
      token: recA.token,
      body: {
        patient_id: pat1,
        facility_id: facA,
        department_id: deptA,
        doctor_id: docA.id,
        service_id: svcCon,
        appointment_date: apptDate,
        appointment_time: '10:00',
        reason: 'Persistent cough',
      },
    });
    assert.equal(apptRes.status, 201, `Appointment booking failed: ${apptRes.text}`);
    const apptId = apptRes.json.data.appointment.id;
    createdApptIds.push(apptId);

    const checkInRes = await request(baseUrl, 'POST', `/api/appointments/${apptId}/check-in`, {
      token: recA.token,
      body: { payer_type: 'self_pay' },
    });
    assert.equal(checkInRes.status, 201, `Check-in failed: ${checkInRes.text}`);
    const visit1 = checkInRes.json.data.visit.id;
    createdVisitIds.push(visit1);

    // 2) Nurse views triage queue & records vitals
    const triageRes = await request(baseUrl, 'POST', `/api/visits/${visit1}/triage`, {
      token: nurseA.token,
      body: {
        bp_systolic: 120,
        bp_diastolic: 80,
        heart_rate: 88,
        temperature: 37.8,
        spo2: 96,
        presenting_symptoms: 'Dry cough x5 days',
        urgent: false,
      },
    });
    assert.equal(triageRes.status, 201, `Triage failed: ${triageRes.text}`);

    // 3) Doctor authorizes emergency exception for clinical flow (preserves finance TB=205800) & creates consultation + Rx + Imaging Order
    const emgVisit = await request(baseUrl, 'POST', `/api/finance/visits/${visit1}/emergency-exception`, {
      token: docA.token,
      body: { reason: 'Stage P5 clinical workflow release verification' },
    });
    assert.equal(emgVisit.status, 200, `Emergency clearance failed: ${emgVisit.text}`);

    const conRes = await request(baseUrl, 'POST', `/api/clinical/visits/${visit1}/consultations`, {
      token: docA.token,
      body: {
        complaints: 'Dry cough and mild fever',
        assessment: 'Suspected lower respiratory tract infection',
        treatment_plan: 'Chest X-Ray and antibiotic course',
        status: 'draft',
      },
    });
    assert.equal(conRes.status, 201, `Create consultation failed: ${conRes.text}`);
    const consult1 = conRes.json.data.consultation.id;
    createdConsultIds.push(consult1);

    const rxRes = await request(baseUrl, 'POST', `/api/clinical/visits/${visit1}/prescriptions`, {
      token: docA.token,
      body: {
        consultation_id: consult1,
        drug_id: drugId,
        quantity: 10,
        dose: '500mg',
        frequency: 'BID',
        duration_days: 5,
      },
    });
    assert.equal(rxRes.status, 201, `Create Rx failed: ${rxRes.text}`);
    const rx1 = rxRes.json.data.prescription.id;
    createdRxIds.push(rx1);

    const imgOrdRes = await request(baseUrl, 'POST', `/api/clinical/visits/${visit1}/service-orders`, {
      token: docA.token,
      body: {
        consultation_id: consult1,
        service_id: svcImg,
        quantity: 1,
        priority: 'urgent',
        clinical_notes: 'Rule out pneumonia',
      },
    });
    assert.equal(imgOrdRes.status, 201, `Create imaging order failed: ${imgOrdRes.text}`);
    const imgOrder1 = imgOrdRes.json.data.service_order.id;
    createdOrderIds.push(imgOrder1);

    const finConRes = await request(baseUrl, 'POST', `/api/clinical/consultations/${consult1}/finalize`, {
      token: docA.token,
      body: {},
    });
    assert.equal(finConRes.status, 200, `Finalize consultation failed: ${finConRes.text}`);

    // Re-apply emergency exception so newly created Rx & Imaging order are cleared for delivery
    const emgItems = await request(baseUrl, 'POST', `/api/finance/visits/${visit1}/emergency-exception`, {
      token: docA.token,
      body: { reason: 'Stage P5 imaging & Rx delivery clearance' },
    });
    assert.equal(emgItems.status, 200);

    // 4) Radiology processes imaging order: schedule -> upload image -> start -> complete -> report -> verify & release
    assert.equal((await request(baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrder1}/schedule`, {
      token: imgA.token,
      body: { scheduled_for: '2026-12-28T11:00:00Z' },
    })).status, 200);

    const imgDoc = await request(baseUrl, 'POST', `/api/documents`, {
      token: imgA.token,
      body: {
        patient_id: pat1,
        visit_id: visit1,
        service_order_id: imgOrder1,
        doc_type: 'radiology_image',
        title: `CXR PA View ${suffix}`,
        original_filename: `cxr_${shortSuffix}.png`,
        content_base64: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]).toString('base64'),
      },
    });
    assert.equal(imgDoc.status, 201);
    if (imgDoc.json?.data?.document?.id) createdDocumentIds.push(imgDoc.json.data.document.id);

    assert.equal((await request(baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrder1}/start`, {
      token: imgA.token,
      body: { patient_identity_verified: true, prep_safety_checklist: 'Pregnancy screen negative' },
    })).status, 200);

    assert.equal((await request(baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrder1}/complete-exam`, {
      token: imgA.token,
      body: { notes: 'PA & lateral views obtained' },
    })).status, 200);

    assert.equal((await request(baseUrl, 'PUT', `/api/diagnostics/imaging/orders/${imgOrder1}/report`, {
      token: imgA.token,
      body: { findings: 'Mild right lower lobe opacity', impression: 'Early pneumonia', abnormal_flag: 'abnormal' },
    })).status, 200);

    assert.equal((await request(baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrder1}/verify-release`, {
      token: imgA.token,
      body: { release_now: true },
    })).status, 200);

    // Doctor reviews released imaging report
    const docReport = await request(baseUrl, 'GET', `/api/clinical/visits/${visit1}/service-orders/${imgOrder1}/report`, {
      token: docA.token,
    });
    assert.equal(docReport.status, 200);

    // 5) Pharmacy validates allergy warning & dispenses partial + idempotent duplicate guard
    const rxDetail = await request(baseUrl, 'GET', `/api/pharmacy/prescriptions/${rx1}`, { token: pharmA.token });
    assert.equal(rxDetail.status, 200);
    assert.equal(rxDetail.json?.data?.prescription?.patient_allergies, 'Penicillin allergy');

    const reqKey = `P5-DISP-${shortSuffix}`;
    const disp1 = await request(baseUrl, 'POST', `/api/pharmacy/prescriptions/${rx1}/dispense`, {
      token: pharmA.token,
      body: { quantity_dispensed: 4, batch_number: 'LOT-P5-1', client_request_id: reqKey },
    });
    assert.equal(disp1.status, 201, `Dispense failed: ${disp1.text}`);

    // Duplicate dispense guard (either idempotent 201 replay or 409 duplicate conflict, never double-dispense)
    const dispDup = await request(baseUrl, 'POST', `/api/pharmacy/prescriptions/${rx1}/dispense`, {
      token: pharmA.token,
      body: { quantity_dispensed: 4, batch_number: 'LOT-P5-1', client_request_id: reqKey },
    });
    assert.ok([200, 201, 409].includes(dispDup.status), `Expected 200/201/409 duplicate guard, got ${dispDup.status}`);
    if (dispDup.status === 201) {
      assert.equal(dispDup.json?.data?.idempotent_replay, true, 'Duplicate client_request_id must replay idempotently');
    }

    // 6) Patient Portal visibility (own records OK, other patient 403)
    const patPortal = await request(baseUrl, 'GET', `/api/portal/me`, { token: patUser1.token });
    assert.equal(patPortal.status, 200, `Patient portal failed: ${patPortal.text}`);
    assert.equal(patPortal.json?.data?.profile?.id, pat1);
    assert.ok((patPortal.json?.data?.released_results || []).length >= 1, 'Patient sees released imaging result');
    assert.ok((patPortal.json?.data?.prescriptions || []).some((p) => p.id === rx1), 'Patient sees prescription');

    const crossPat = await request(baseUrl, 'GET', `/api/portal/me?patient_id=${pat2}`, { token: patUser1.token });
    assert.equal(crossPat.status, 403, 'Patient must NOT access another patient portal record');

    // ==================== WORKFLOW B: INPATIENT + SECURITY ====================
    const admReq = await request(baseUrl, 'POST', '/api/hospital-ops/admission-requests', {
      token: docA.token,
      body: { visit_id: visit1, preferred_ward_id: wardA, urgency: 'urgent', admission_reason: 'Inpatient observation' },
    });
    assert.equal(admReq.status, 201, `Admission request failed: ${admReq.text}`);
    const admReqId = admReq.json.data.id;

    const admRev = await request(baseUrl, 'POST', `/api/hospital-ops/admission-requests/${admReqId}/review`, {
      token: wardAUser.token,
      body: { decision: 'admitted', bed_id: bedA, daily_bed_rate: 15000 },
    });
    assert.equal(admRev.status, 200, `Admission approval failed: ${admRev.text}`);
    const admId = admRev.json?.data?.admission_detail?.admission?.id ?? admRev.json?.data?.admission?.id ?? admRev.json?.data?.admission_id;
    assert.ok(admId, `Expected admission id in review response: ${admRev.text}`);
    createdAdmissionIds.push(admId);

    const assignN = await request(baseUrl, 'POST', `/api/hospital-ops/admissions/${admId}/assign-nurse`, {
      token: docA.token,
      body: { nurse_id: nurseA.id, handover_notes: 'Monitor vitals q4h' },
    });
    assert.equal(assignN.status, 200);
    const assignId = assignN.json.data.assignment_id;

    const ackN = await request(baseUrl, 'POST', `/api/hospital-ops/nurse-assignments/${assignId}/acknowledge`, {
      token: nurseA.token,
      body: { acknowledgement_notes: 'Assumed care' },
    });
    assert.equal(ackN.status, 200);

    const marRes = await request(baseUrl, 'POST', `/api/hospital-ops/visits/${visit1}/mar`, {
      token: nurseA.token,
      body: {
        admission_id: admId,
        prescription_id: rx1,
        drug_id: drugId,
        dose_given: '500mg',
        route: 'oral',
        administration_status: 'held',
        notes: 'Held pending doctor review of penicillin allergy',
      },
    });
    assert.equal(marRes.status, 201, `MAR withheld record failed: ${marRes.text}`);

    // Cross-facility security assertions
    assert.equal((await request(baseUrl, 'GET', `/api/patients/${pat1}`, { token: docB.token })).status, 403);
    assert.equal((await request(baseUrl, 'GET', `/api/visits/${visit1}`, { token: docB.token })).status, 403);
    assert.equal((await request(baseUrl, 'GET', `/api/clinical/consultations/${consult1}`, { token: docB.token })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/clinical/consultations/${consult1}/diagnoses`, { token: pharmA.token, body: { diagnosis_id: 1 } })).status, 403);
  } finally {
    if (createdVisitIds.length) {
      await pool.execute(`DELETE FROM medication_administrations WHERE visit_id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds);
      await pool.execute(`DELETE FROM billing_events WHERE visit_id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds);
    }
    if (createdDocumentIds.length) {
      await pool.execute(`DELETE FROM patient_documents WHERE id IN (${createdDocumentIds.map(() => '?').join(',')})`, createdDocumentIds);
    }
    if (createdVisitIds.length) {
      await pool.execute(`DELETE FROM admission_requests WHERE visit_id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds);
    }
    if (createdAdmissionIds.length) {
      await pool.execute(`DELETE FROM admission_nurse_assignments WHERE admission_id IN (${createdAdmissionIds.map(() => '?').join(',')})`, createdAdmissionIds);
      await pool.execute(`DELETE FROM admissions WHERE id IN (${createdAdmissionIds.map(() => '?').join(',')})`, createdAdmissionIds);
    }
    if (createdVisitIds.length) {
      await pool.execute(`DELETE FROM admission_nurse_assignments WHERE admission_id IN (SELECT id FROM admissions WHERE visit_id IN (${createdVisitIds.map(() => '?').join(',')}))`, createdVisitIds);
      await pool.execute(`DELETE FROM admissions WHERE visit_id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds);
    }
    if (createdRxIds.length) {
      await pool.execute(`DELETE FROM drug_stock_movements WHERE drug_id IN (${createdDrugIds.map(() => '?').join(',')})`, createdDrugIds);
      await pool.execute(`DELETE FROM prescription_dispensations WHERE prescription_id IN (${createdRxIds.map(() => '?').join(',')})`, createdRxIds);
      await pool.execute(`DELETE FROM prescriptions WHERE id IN (${createdRxIds.map(() => '?').join(',')})`, createdRxIds);
    }
    if (createdOrderIds.length) {
      await pool.execute(`DELETE FROM diagnostic_reports WHERE service_order_id IN (${createdOrderIds.map(() => '?').join(',')})`, createdOrderIds);
      await pool.execute(`DELETE FROM service_orders WHERE id IN (${createdOrderIds.map(() => '?').join(',')})`, createdOrderIds);
    }
    if (createdConsultIds.length) {
      await pool.execute(`DELETE FROM consultation_lifecycle_events WHERE consultation_id IN (${createdConsultIds.map(() => '?').join(',')})`, createdConsultIds);
      await pool.execute(`DELETE FROM consultations WHERE id IN (${createdConsultIds.map(() => '?').join(',')})`, createdConsultIds);
    }
    if (createdVisitIds.length) {
      await pool.execute(`DELETE FROM patient_documents WHERE visit_id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds);
      await pool.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds);
      await pool.execute(`DELETE FROM triage WHERE visit_id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds);
      await pool.execute(`DELETE FROM visit_queues WHERE visit_id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds);
      await pool.execute(`DELETE FROM visits WHERE id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds);
    }
    if (createdApptIds.length) {
      await pool.execute(`DELETE FROM visit_queues WHERE appointment_id IN (${createdApptIds.map(() => '?').join(',')})`, createdApptIds);
      await pool.execute(`DELETE FROM appointment_calendar_syncs WHERE appointment_id IN (${createdApptIds.map(() => '?').join(',')})`, createdApptIds);
      await pool.execute(`DELETE FROM appointments WHERE id IN (${createdApptIds.map(() => '?').join(',')})`, createdApptIds);
    }
    if (createdPatientIds.length) {
      await pool.execute(`DELETE FROM billing_events WHERE visit_id IN (SELECT id FROM visits WHERE patient_id IN (${createdPatientIds.map(() => '?').join(',')}))`, createdPatientIds);
      await pool.execute(`DELETE FROM triage WHERE visit_id IN (SELECT id FROM visits WHERE patient_id IN (${createdPatientIds.map(() => '?').join(',')}))`, createdPatientIds);
      await pool.execute(`DELETE FROM visit_queues WHERE patient_id IN (${createdPatientIds.map(() => '?').join(',')})`, createdPatientIds);
      await pool.execute(`DELETE FROM visits WHERE patient_id IN (${createdPatientIds.map(() => '?').join(',')})`, createdPatientIds);
      await pool.execute(`DELETE FROM patient_portal_accounts WHERE patient_id IN (${createdPatientIds.map(() => '?').join(',')})`, createdPatientIds);
      await pool.execute(`DELETE FROM patients WHERE id IN (${createdPatientIds.map(() => '?').join(',')})`, createdPatientIds);
    }
    if (createdUserIds.length) {
      await pool.execute(`DELETE FROM audit_logs WHERE user_id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
      await pool.execute(`DELETE FROM user_sessions WHERE user_id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
      await pool.execute(`DELETE FROM user_roles WHERE user_id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
      await pool.execute(`DELETE FROM users WHERE id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
    }
    if (createdDrugIds.length) {
      await pool.execute(`DELETE FROM drugs WHERE id IN (${createdDrugIds.map(() => '?').join(',')})`, createdDrugIds);
    }
    if (createdServiceIds.length) {
      await pool.execute(`DELETE FROM service_prices WHERE service_id IN (${createdServiceIds.map(() => '?').join(',')})`, createdServiceIds);
      await pool.execute(`DELETE FROM services WHERE id IN (${createdServiceIds.map(() => '?').join(',')})`, createdServiceIds);
    }
    if (createdBedIds.length) {
      await pool.execute(`DELETE FROM beds WHERE id IN (${createdBedIds.map(() => '?').join(',')})`, createdBedIds);
    }
    if (createdWardIds.length) {
      await pool.execute(`DELETE FROM wards WHERE id IN (${createdWardIds.map(() => '?').join(',')})`, createdWardIds);
    }
    if (createdDeptIds.length) {
      await pool.execute(`DELETE FROM departments WHERE id IN (${createdDeptIds.map(() => '?').join(',')})`, createdDeptIds);
    }
    if (createdFacilityIds.length) {
      await pool.execute(`DELETE FROM facilities WHERE id IN (${createdFacilityIds.map(() => '?').join(',')})`, createdFacilityIds);
    }
    await new Promise((resolve) => server.close(resolve));
  }
});
