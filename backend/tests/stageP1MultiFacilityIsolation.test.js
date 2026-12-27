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

test('MEDLINK Stage P1 — Multi-Facility Isolation Remediation Across 5 Clinical Modules (medlink_test)', async () => {
  const [[dbRow]] = await pool.execute('SELECT DATABASE() AS db');
  assert.equal(dbRow.db, 'medlink_test', 'Tests MUST run exclusively against medlink_test');

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const suffix = Date.now();
  const shortSuffix = String(suffix).slice(-8);
  const hash = bcrypt.hashSync('Password123!', 4);

  const createdFacilityIds = [];
  const createdDeptIds = [];
  const createdServiceIds = [];
  const createdDrugIds = [];
  const createdUserIds = [];
  const createdPatientIds = [];
  const createdVisitIds = [];
  const createdConsultIds = [];
  const createdOrderIds = [];
  const createdSpecimenIds = [];
  const createdReportIds = [];
  const createdRxIds = [];
  const createdDispIds = [];

  try {
    // 1. Facilities A and B
    const [fA] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`P1-A-${suffix}`, `StageP1 Facility A ${suffix}`]
    );
    const [fB] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`P1-B-${suffix}`, `StageP1 Facility B ${suffix}`]
    );
    const facA = fA.insertId;
    const facB = fB.insertId;
    createdFacilityIds.push(facA, facB);

    // 2. Departments
    const [dA] = await pool.execute(
      `INSERT INTO departments (name, facility_id, is_active) VALUES (?, ?, 1)`,
      [`P1 Dept A ${suffix}`, facA]
    );
    const [dB] = await pool.execute(
      `INSERT INTO departments (name, facility_id, is_active) VALUES (?, ?, 1)`,
      [`P1 Dept B ${suffix}`, facB]
    );
    const deptA = dA.insertId;
    const deptB = dB.insertId;
    createdDeptIds.push(deptA, deptB);

    // 3. Services (consultation, lab, imaging)
    const [sCon] = await pool.execute(
      `INSERT INTO services (rhic_code, name, service_type, is_active, facility_id) VALUES (?, ?, 'consultation', 1, ?)`,
      [`P1-CON-${suffix}`, `P1 Consult ${suffix}`, facA]
    );
    const [sLab] = await pool.execute(
      `INSERT INTO services (rhic_code, name, service_type, is_active, facility_id) VALUES (?, ?, 'lab', 1, ?)`,
      [`P1-LAB-${suffix}`, `P1 Lab ${suffix}`, facB]
    );
    const [sImg] = await pool.execute(
      `INSERT INTO services (rhic_code, name, service_type, is_active, facility_id) VALUES (?, ?, 'imaging', 1, ?)`,
      [`P1-IMG-${suffix}`, `P1 Imaging ${suffix}`, facB]
    );
    const svcCon = sCon.insertId;
    const svcLab = sLab.insertId;
    const svcImg = sImg.insertId;
    createdServiceIds.push(svcCon, svcLab, svcImg);

    // 4. Drug
    const [drRes] = await pool.execute(
      `INSERT INTO drugs (code, name, unit, unit_price, stock_qty, is_active) VALUES (?, ?, 'tablet', 100.00, 50, 1)`,
      [`P1-DRG-${suffix}`, `P1 Drug ${suffix}`]
    );
    const drugId = drRes.insertId;
    createdDrugIds.push(drugId);

    // 5. Roles & Scoped Users
    const [roleRows] = await pool.execute(
      `SELECT id, name FROM roles WHERE name IN ('receptionist', 'nurse', 'doctor', 'lab', 'imaging', 'pharmacist')`
    );
    const roleMap = Object.fromEntries(roleRows.map((r) => [r.name, r.id]));

    async function createUser(prefix, roleName, assignments) {
      const email = `${prefix}_${suffix}@medlink.test`;
      const primaryFac = assignments[0]?.facilityId || null;
      const [uRes] = await pool.execute(
        `INSERT INTO users (full_name, email, password_hash, primary_facility_id, is_active, account_status, user_type)
         VALUES (?, ?, ?, ?, 1, 'active', 'staff')`,
        [`${prefix} ${suffix}`, email, hash, primaryFac]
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

    const recA = await createUser('p1_rec_a', 'receptionist', [{ facilityId: facA, scopeType: 'facility' }]);
    const recMulti = await createUser('p1_rec_multi', 'receptionist', [
      { facilityId: facA, scopeType: 'facility' },
      { facilityId: facB, scopeType: 'facility' },
    ]);
    const nurseA = await createUser('p1_nurse_a', 'nurse', [{ facilityId: facA, scopeType: 'facility' }]);
    const docA = await createUser('p1_doc_a', 'doctor', [{ facilityId: facA, scopeType: 'facility' }]);
    const docB = await createUser('p1_doc_b', 'doctor', [{ facilityId: facB, scopeType: 'facility' }]);
    const labA = await createUser('p1_lab_a', 'lab', [{ facilityId: facA, scopeType: 'facility' }]);
    const radA = await createUser('p1_rad_a', 'imaging', [{ facilityId: facA, scopeType: 'facility' }]);
    const pharmA = await createUser('p1_pharm_a', 'pharmacist', [{ facilityId: facA, scopeType: 'facility' }]);

    // 6. Patients in Facility A and Facility B
    const [pA] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, date_of_birth, sex, phone, registered_facility_id)
       VALUES (?, ?, '1990-01-10', 'M', '0788200001', ?)`,
      [`P1A-${shortSuffix}`, `StageP1 Patient A ${suffix}`, facA]
    );
    const [pB] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, date_of_birth, sex, phone, registered_facility_id)
       VALUES (?, ?, '1992-02-20', 'F', '0788200002', ?)`,
      [`P1B-${shortSuffix}`, `StageP1 Patient B ${suffix}`, facB]
    );
    const patA = pA.insertId;
    const patB = pB.insertId;
    createdPatientIds.push(patA, patB);

    // 7. Visits & Queues in Facility A and Facility B
    const [vA] = await pool.execute(
      `INSERT INTO visits (visit_no, patient_id, facility_id, service_id, payer_type, visit_type, is_new_case, status, created_by)
       VALUES (?, ?, ?, ?, 'self_pay', 'OPD', 1, 'in_progress', ?)`,
      [`VP1A-${shortSuffix}`, patA, facA, svcCon, recA.id]
    );
    const [vB] = await pool.execute(
      `INSERT INTO visits (visit_no, patient_id, facility_id, service_id, payer_type, visit_type, is_new_case, status, created_by)
       VALUES (?, ?, ?, ?, 'self_pay', 'OPD', 1, 'in_progress', ?)`,
      [`VP1B-${shortSuffix}`, patB, facB, svcCon, recMulti.id]
    );
    const visitA = vA.insertId;
    const visitB = vB.insertId;
    createdVisitIds.push(visitA, visitB);

    await pool.execute(
      `INSERT INTO visit_queues (visit_id, patient_id, department_id, assigned_doctor_id, queue_number, queue_status, visit_source)
       VALUES (?, ?, ?, ?, ?, 'awaiting_doctor', 'walk_in'),
              (?, ?, ?, ?, ?, 'awaiting_doctor', 'walk_in')`,
      [visitA, patA, deptA, docA.id, `QP1A-${shortSuffix}`, visitB, patB, deptB, docB.id, `QP1B-${shortSuffix}`]
    );

    // 8. Consultation in Facility B
    const [cB] = await pool.execute(
      `INSERT INTO consultations (visit_id, doctor_id, status, complaints, clinical_notes)
       VALUES (?, ?, 'draft', 'Fever', 'Facility B consult')`,
      [visitB, docB.id]
    );
    const consultB = cB.insertId;
    createdConsultIds.push(consultB);

    // 9. Lab Order, Specimen, Imaging Order, Report in Facility B
    const [loB] = await pool.execute(
      `INSERT INTO service_orders (visit_id, service_id, ordered_by, quantity, unit_price, priority, status, workflow_stage)
       VALUES (?, ?, ?, 1, 5000.00, 'routine', 'ordered', 'pending')`,
      [visitB, svcLab, docB.id]
    );
    const labOrderB = loB.insertId;
    const [ioB] = await pool.execute(
      `INSERT INTO service_orders (visit_id, service_id, ordered_by, quantity, unit_price, priority, status, workflow_stage)
       VALUES (?, ?, ?, 1, 10000.00, 'routine', 'ordered', 'pending')`,
      [visitB, svcImg, docB.id]
    );
    const imgOrderB = ioB.insertId;
    createdOrderIds.push(labOrderB, imgOrderB);

    const [spB] = await pool.execute(
      `INSERT INTO lab_specimens (service_order_id, accession_no, specimen_type, collection_status, collected_by, collected_at)
       VALUES (?, ?, 'blood', 'collected', ?, NOW())`,
      [labOrderB, `ACP1B-${shortSuffix}`, docB.id]
    );
    const specimenB = spB.insertId;
    createdSpecimenIds.push(specimenB);

    const [repB] = await pool.execute(
      `INSERT INTO diagnostic_reports (service_order_id, modality, result_status, abnormal_flag, result_text, entered_by, entered_at)
       VALUES (?, 'lab', 'released', 'critical', 'Critical value in Fac B', ?, NOW())`,
      [labOrderB, docB.id]
    );
    const reportB = repB.insertId;
    createdReportIds.push(reportB);

    // 10. Prescription & Dispensation in Facility B
    const [rxBRes] = await pool.execute(
      `INSERT INTO prescriptions (visit_id, consultation_id, drug_id, prescribed_by, dose, frequency, duration_days, quantity, unit_price, status)
       VALUES (?, ?, ?, ?, '500mg', 'BID', 5, 10, 100.00, 'paid')`,
      [visitB, consultB, drugId, docB.id]
    );
    const rxB = rxBRes.insertId;
    createdRxIds.push(rxB);

    const [dispBRes] = await pool.execute(
      `INSERT INTO prescription_dispensations (prescription_id, visit_id, drug_id, dispensed_by, quantity_dispensed, dispense_type, status)
       VALUES (?, ?, ?, ?, 2, 'partial', 'recorded')`,
      [rxB, visitB, drugId, pharmA.id]
    );
    const dispB = dispBRes.insertId;
    createdDispIds.push(dispB);

    // ==================== TESTS ====================

    // A. PATIENTS
    const listPatA = await request(baseUrl, 'GET', `/api/patients?search=${suffix}`, { token: recA.token });
    assert.equal(listPatA.status, 200);
    const patAIds = (listPatA.json?.data?.patients || []).map((p) => p.id);
    assert.ok(patAIds.includes(patA), 'recA sees Facility A patient');
    assert.ok(!patAIds.includes(patB), 'recA must NOT see Facility B patient');

    const listPatMulti = await request(baseUrl, 'GET', `/api/patients?search=${suffix}`, { token: recMulti.token });
    assert.equal(listPatMulti.status, 200);
    const patMultiIds = (listPatMulti.json?.data?.patients || []).map((p) => p.id);
    assert.ok(patMultiIds.includes(patA) && patMultiIds.includes(patB), 'Multi-facility rec sees both A and B');

    assert.equal((await request(baseUrl, 'GET', `/api/patients?facility_id=${facB}`, { token: recA.token })).status, 403);
    assert.equal((await request(baseUrl, 'GET', `/api/patients/${patA}`, { token: recA.token })).status, 200);
    assert.equal((await request(baseUrl, 'GET', `/api/patients/${patB}`, { token: recA.token })).status, 403);
    assert.equal((await request(baseUrl, 'PATCH', `/api/patients/${patB}`, { token: recA.token, body: { phone: '0788999999' } })).status, 403);
    assert.equal((await request(baseUrl, 'GET', `/api/patients/${patB}/contacts`, { token: recA.token })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/patients/${patB}/contacts`, { token: recA.token, body: { full_name: 'Test EC', relationship: 'Sibling', phone: '0788333444' } })).status, 403);
    assert.equal((await request(baseUrl, 'GET', `/api/patients/${patB}/history`, { token: recA.token })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/patients/check-duplicates`, { token: recA.token, body: { facility_id: facB, phone: '0788200002' } })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/patients`, { token: recA.token, body: { full_name: 'Cross Fac Pat', sex: 'M', date_of_birth: '1990-01-01', registered_facility_id: facB } })).status, 403);

    // B. VISITS & TRIAGE
    const listVisA = await request(baseUrl, 'GET', `/api/visits?search=${suffix}`, { token: recA.token });
    assert.equal(listVisA.status, 200);
    const visAIds = (listVisA.json?.data?.visits || []).map((v) => v.id);
    assert.ok(visAIds.includes(visitA) && !visAIds.includes(visitB), 'recA visits list excludes Facility B');

    const listVisMulti = await request(baseUrl, 'GET', `/api/visits?search=${suffix}`, { token: recMulti.token });
    assert.equal(listVisMulti.status, 200);
    const visMultiIds = (listVisMulti.json?.data?.visits || []).map((v) => v.id);
    assert.ok(visMultiIds.includes(visitA) && visMultiIds.includes(visitB), 'recMulti visits list includes both');

    assert.equal((await request(baseUrl, 'GET', `/api/visits?facility_id=${facB}`, { token: recA.token })).status, 403);
    assert.equal((await request(baseUrl, 'GET', `/api/visits/${visitA}`, { token: recA.token })).status, 200);
    assert.equal((await request(baseUrl, 'GET', `/api/visits/${visitB}`, { token: recA.token })).status, 403);
    assert.equal((await request(baseUrl, 'PATCH', `/api/visits/${visitB}/queue`, { token: recA.token, body: { queue_status: 'waiting_triage' } })).status, 403);
    assert.equal((await request(baseUrl, 'GET', `/api/visits/${visitB}/triage`, { token: nurseA.token })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/visits/${visitB}/triage`, { token: nurseA.token, body: { spo2: 98, urgent: false } })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/visits`, { token: recA.token, body: { patient_id: patB, facility_id: facA, visit_type: 'OPD', visit_source: 'walk_in' } })).status, 403);

    // C. CONSULTATIONS & CLINICAL
    const docQ = await request(baseUrl, 'GET', `/api/clinical/doctor-queue?search=${suffix}`, { token: docA.token });
    assert.equal(docQ.status, 200);
    const docQVisitIds = (docQ.json?.data?.visits || docQ.json?.data?.queue || []).map((v) => v.id || v.visit_id);
    assert.ok(docQVisitIds.includes(visitA) && !docQVisitIds.includes(visitB), 'docA queue excludes Facility B');

    assert.equal((await request(baseUrl, 'GET', `/api/clinical/doctor-queue?facility_id=${facB}`, { token: docA.token })).status, 403);
    assert.equal((await request(baseUrl, 'GET', `/api/clinical/visits/${visitB}/workspace`, { token: docA.token })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/clinical/visits/${visitB}/consultations`, { token: docA.token, body: { complaints: 'IDOR' } })).status, 403);
    assert.equal((await request(baseUrl, 'GET', `/api/clinical/consultations/${consultB}`, { token: docA.token })).status, 403);
    assert.equal((await request(baseUrl, 'PATCH', `/api/clinical/consultations/${consultB}`, { token: docA.token, body: { clinical_notes: 'IDOR' } })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/clinical/consultations/${consultB}/finalize`, { token: docA.token, body: {} })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/clinical/visits/${visitB}/prescriptions`, { token: docA.token, body: { drug_id: drugId, quantity: 5, dose: '500mg', frequency: 'OD' } })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/clinical/prescriptions/${rxB}/cancel`, { token: docA.token, body: {} })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/clinical/visits/${visitB}/service-orders`, { token: docA.token, body: { service_id: svcLab } })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/clinical/service-orders/${labOrderB}/cancel`, { token: docA.token, body: { reason: 'IDOR' } })).status, 403);

    // D. DIAGNOSTICS (Lab & Imaging)
    const labListA = await request(baseUrl, 'GET', `/api/diagnostics/lab/orders?search=${suffix}`, { token: labA.token });
    assert.equal(labListA.status, 200);
    assert.ok(!(labListA.json?.data?.orders || []).some((o) => o.id === labOrderB), 'labA list excludes Facility B lab order');
    assert.equal((await request(baseUrl, 'GET', `/api/diagnostics/dashboard?facility_id=${facB}`, { token: labA.token })).status, 403);
    assert.equal((await request(baseUrl, 'GET', `/api/diagnostics/lab/orders/${labOrderB}`, { token: labA.token })).status, 403);
    assert.equal((await request(baseUrl, 'PATCH', `/api/diagnostics/lab/orders/${labOrderB}/priority`, { token: labA.token, body: { priority: 'urgent' } })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderB}/specimens`, { token: labA.token, body: { specimen_type: 'blood' } })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/diagnostics/lab/specimens/${specimenB}/reject`, { token: labA.token, body: { rejection_reason: 'IDOR reject' } })).status, 403);
    assert.equal((await request(baseUrl, 'PUT', `/api/diagnostics/lab/orders/${labOrderB}/result`, { token: labA.token, body: { result_text: 'IDOR' } })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderB}/verify`, { token: labA.token, body: {} })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderB}/release`, { token: labA.token, body: {} })).status, 403);

    const imgListA = await request(baseUrl, 'GET', `/api/diagnostics/imaging/orders?search=${suffix}`, { token: radA.token });
    assert.equal(imgListA.status, 200);
    assert.ok(!(imgListA.json?.data?.orders || []).some((o) => o.id === imgOrderB), 'radA list excludes Facility B imaging order');
    assert.equal((await request(baseUrl, 'GET', `/api/diagnostics/imaging/orders/${imgOrderB}`, { token: radA.token })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrderB}/schedule`, { token: radA.token, body: { scheduled_for: '2026-12-28T10:00:00Z' } })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrderB}/start`, { token: radA.token, body: {} })).status, 403);
    assert.equal((await request(baseUrl, 'PUT', `/api/diagnostics/imaging/orders/${imgOrderB}/report`, { token: radA.token, body: { findings: 'IDOR findings' } })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrderB}/verify-release`, { token: radA.token, body: {} })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/diagnostics/reports/${reportB}/acknowledge-critical`, { token: docA.token, body: {} })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/diagnostics/reports/${reportB}/amend`, { token: labA.token, body: { amendment_reason: 'IDOR amendment' } })).status, 403);

    // E. PHARMACY
    const pharmDash = await request(baseUrl, 'GET', `/api/pharmacy/dashboard`, { token: pharmA.token });
    assert.equal(pharmDash.status, 200);
    assert.ok(!(pharmDash.json?.data?.recent_dispensations || []).some((d) => d.id === dispB), 'pharmA dashboard excludes Facility B dispensations');
    assert.equal((await request(baseUrl, 'GET', `/api/pharmacy/dashboard?facility_id=${facB}`, { token: pharmA.token })).status, 403);

    const rxListA = await request(baseUrl, 'GET', `/api/pharmacy/prescriptions?search=${suffix}`, { token: pharmA.token });
    assert.equal(rxListA.status, 200);
    assert.ok(!(rxListA.json?.data?.prescriptions || []).some((r) => r.id === rxB), 'pharmA list excludes Facility B prescription');

    const dispListA = await request(baseUrl, 'GET', `/api/pharmacy/dispensations?search=${suffix}`, { token: pharmA.token });
    assert.equal(dispListA.status, 200);
    assert.ok(!(dispListA.json?.data?.dispensations || []).some((d) => d.id === dispB), 'pharmA dispensations exclude Facility B');

    assert.equal((await request(baseUrl, 'GET', `/api/pharmacy/prescriptions/${rxB}`, { token: pharmA.token })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxB}/dispense`, { token: pharmA.token, body: { quantity_dispensed: 1 } })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxB}/cancel`, { token: pharmA.token, body: { reason: 'IDOR cancel' } })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/pharmacy/dispensations/${dispB}/reverse`, { token: pharmA.token, body: { reason: 'IDOR reverse' } })).status, 403);
  } finally {
    if (createdDispIds.length) {
      await pool.execute(`DELETE FROM prescription_dispensations WHERE id IN (${createdDispIds.map(() => '?').join(',')})`, createdDispIds);
    }
    if (createdRxIds.length) {
      await pool.execute(`DELETE FROM prescriptions WHERE id IN (${createdRxIds.map(() => '?').join(',')})`, createdRxIds);
    }
    if (createdReportIds.length) {
      await pool.execute(`DELETE FROM diagnostic_reports WHERE id IN (${createdReportIds.map(() => '?').join(',')})`, createdReportIds);
    }
    if (createdSpecimenIds.length) {
      await pool.execute(`DELETE FROM lab_specimens WHERE id IN (${createdSpecimenIds.map(() => '?').join(',')})`, createdSpecimenIds);
    }
    if (createdOrderIds.length) {
      await pool.execute(`DELETE FROM service_orders WHERE id IN (${createdOrderIds.map(() => '?').join(',')})`, createdOrderIds);
    }
    if (createdConsultIds.length) {
      await pool.execute(`DELETE FROM consultations WHERE id IN (${createdConsultIds.map(() => '?').join(',')})`, createdConsultIds);
    }
    if (createdVisitIds.length) {
      await pool.execute(`DELETE FROM visit_queues WHERE visit_id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds);
      await pool.execute(`DELETE FROM visits WHERE id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds);
    }
    if (createdPatientIds.length) {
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
      await pool.execute(`DELETE FROM services WHERE id IN (${createdServiceIds.map(() => '?').join(',')})`, createdServiceIds);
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
