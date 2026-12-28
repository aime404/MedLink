const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const app = require('../src/app');
const env = require('../src/config/env');
const { pool } = require('../src/config/db');
const { signPrescriptionData } = require('../src/utils/prescriptionSignature');
const { buildLiveIpsSummary } = require('../src/services/ips.service');

async function generateAccessToken(payload) {
  const jti = crypto.randomUUID();
  await pool.execute(
    `INSERT INTO user_sessions (jti, user_id, last_activity_at, idle_expires_at, absolute_expires_at, status)
     VALUES (?, ?, NOW(), DATE_ADD(NOW(), INTERVAL 2 HOUR), DATE_ADD(NOW(), INTERVAL 8 HOUR), 'active')`,
    [jti, payload.sub]
  );
  return jwt.sign(
    { ...payload, jti, tv: 1 },
    env.jwt.secret,
    { expiresIn: '2h', issuer: 'medlink-api', audience: 'medlink-clients' }
  );
}

function requestJson(server, method, path, token, body = null) {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: addr.port,
        path,
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        },
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, body: JSON.parse(data) });
          } catch {
            resolve({ status: res.statusCode, body: data });
          }
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

describe('MEDLINK Stage P11 — Official MINISANTE HMIS Reporting & Clinical Gaps', () => {
  let server;
  let facilityId;
  let otherFacilityId;
  let hmis1Id;
  let hmis2Id;
  let nurseId;
  let hmis1Token;
  let hmis2Token;
  let nurseToken;
  let adminToken;
  let patientId;
  let visitId;
  let wardId;
  let bedId;
  let admissionId;
  let rxId;
  let drugId;
  const createdHmisIds = [];

  before(async () => {
    server = app.listen(0);
    const [[fac]] = await pool.execute(`SELECT id FROM facilities ORDER BY id ASC LIMIT 1`);
    facilityId = fac.id;
    const [[otherFac]] = await pool.execute(`SELECT id FROM facilities WHERE id <> ? ORDER BY id ASC LIMIT 1`, [facilityId]);
    otherFacilityId = otherFac ? otherFac.id : null;

    const [[admin]] = await pool.execute(`SELECT id, email FROM users WHERE is_active = 1 ORDER BY id ASC LIMIT 1`);
    adminToken = await generateAccessToken({ sub: admin.id, id: admin.id, email: admin.email, role: 'admin', facility_id: facilityId });

    const suffix = Date.now().toString(36);
    const [[hmisRole]] = await pool.execute(`SELECT id FROM roles WHERE name = 'hmis_officer' LIMIT 1`);
    const [[nurseRole]] = await pool.execute(`SELECT id FROM roles WHERE name = 'nurse' LIMIT 1`);

    const [u1] = await pool.execute(
      `INSERT INTO users (full_name, email, password_hash, primary_facility_id, user_type, account_status, is_active) VALUES (?, ?, 'hash', ?, 'staff', 'active', 1)`,
      [`P11 HMIS 1 ${suffix}`, `p11_hmis1_${suffix}@medlink.test`, facilityId]
    );
    const [u2] = await pool.execute(
      `INSERT INTO users (full_name, email, password_hash, primary_facility_id, user_type, account_status, is_active) VALUES (?, ?, 'hash', ?, 'staff', 'active', 1)`,
      [`P11 HMIS 2 ${suffix}`, `p11_hmis2_${suffix}@medlink.test`, facilityId]
    );
    const [u3] = await pool.execute(
      `INSERT INTO users (full_name, email, password_hash, primary_facility_id, user_type, account_status, is_active) VALUES (?, ?, 'hash', ?, 'staff', 'active', 1)`,
      [`P11 Nurse ${suffix}`, `p11_nurse_${suffix}@medlink.test`, facilityId]
    );
    hmis1Id = u1.insertId;
    hmis2Id = u2.insertId;
    nurseId = u3.insertId;
    await pool.execute(`INSERT INTO user_roles (user_id, role_id, facility_id, is_active) VALUES (?, ?, ?, 1), (?, ?, ?, 1), (?, ?, ?, 1)`, [
      hmis1Id, hmisRole.id, facilityId,
      hmis2Id, hmisRole.id, facilityId,
      nurseId, nurseRole.id, facilityId,
    ]);

    hmis1Token = await generateAccessToken({ sub: hmis1Id, id: hmis1Id, email: `p11_hmis1_${suffix}@medlink.test`, role: 'hmis_officer', facility_id: facilityId });
    hmis2Token = await generateAccessToken({ sub: hmis2Id, id: hmis2Id, email: `p11_hmis2_${suffix}@medlink.test`, role: 'hmis_officer', facility_id: facilityId });
    nurseToken = await generateAccessToken({ sub: nurseId, id: nurseId, email: `p11_nurse_${suffix}@medlink.test`, role: 'nurse', facility_id: facilityId });

    // Create synthetic patient, visit, ward with hourly_rate, bed, admission & prescription
    const [patRes] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, date_of_birth, sex, phone, registered_facility_id)
       VALUES (?, ?, '1992-05-10', 'F', '0780000011', ?)`,
      [`P11PAT-${suffix}`, `P11 Synthetic Patient ${suffix}`, facilityId]
    );
    patientId = patRes.insertId;

    const [visRes] = await pool.execute(
      `INSERT INTO visits (visit_no, patient_id, facility_id, visit_type, status, payer_type, created_by)
       VALUES (?, ?, ?, 'IPD', 'in_progress', 'self_pay', ?)`,
      [`P11VIS-${suffix}`, patientId, facilityId, admin.id]
    );
    visitId = visRes.insertId;

    const [[dept]] = await pool.execute(`SELECT id FROM departments WHERE facility_id = ? ORDER BY id ASC LIMIT 1`, [facilityId]);
    const [wRes] = await pool.execute(
      `INSERT INTO wards (facility_id, department_id, ward_name, ward_type, hourly_rate, is_active)
       VALUES (?, ?, ?, 'general', 2500.00, 1)`,
      [facilityId, dept.id, `P11 Hourly Ward ${suffix}`]
    );
    wardId = wRes.insertId;

    const [bRes] = await pool.execute(
      `INSERT INTO beds (ward_id, facility_id, bed_number, status) VALUES (?, ?, ?, 'occupied')`,
      [wardId, facilityId, `P11B-${suffix}`]
    );
    bedId = bRes.insertId;

    const [aRes] = await pool.execute(
      `INSERT INTO admissions (visit_id, patient_id, facility_id, bed_id, admitting_doctor_id, admitted_at, status, billing_basis, hours_billed)
       VALUES (?, ?, ?, ?, ?, DATE_SUB(NOW(), INTERVAL 3 HOUR), 'admitted', 'hourly', 0)`,
      [visitId, patientId, facilityId, bedId, admin.id]
    );
    admissionId = aRes.insertId;

    const [[drug]] = await pool.execute(`SELECT id FROM drugs ORDER BY id ASC LIMIT 1`);
    drugId = drug.id;
    const [rxRes] = await pool.execute(
      `INSERT INTO prescriptions (visit_id, drug_id, prescribed_by, dose, frequency, duration_days, quantity, unit_price, status)
       VALUES (?, ?, ?, '500mg', 'TID', 5, 15, 100.00, 'prescribed')`,
      [visitId, drugId, admin.id]
    );
    rxId = rxRes.insertId;
    const sig = signPrescriptionData({
      prescriptionId: rxId,
      visitId,
      drugId,
      prescribedBy: admin.id,
      prescriberName: 'Dr. P11 Signer',
      licenseNo: 'RW-MD-111',
    });
    await pool.execute(
      `UPDATE prescriptions SET prescription_no = ?, qr_verification_token = ?, digital_signature_hash = ?, signed_by = ?, signed_at = ?, prescriber_name_snapshot = ?, prescriber_license_snapshot = ? WHERE id = ?`,
      [sig.prescription_no, sig.qr_verification_token, sig.digital_signature_hash, sig.signed_by, sig.signed_at, sig.prescriber_name_snapshot, sig.prescriber_license_snapshot, rxId]
    );
  });

  after(async () => {
    if (server) server.close();
    try {
      for (const hid of createdHmisIds) {
        await pool.execute(`DELETE FROM hmis_reports WHERE id = ?`, [hid]);
      }
      await pool.execute(`DELETE FROM billing_events WHERE visit_id = ?`, [visitId]);
      await pool.execute(`DELETE FROM prescriptions WHERE id = ?`, [rxId]);
      await pool.execute(`DELETE FROM admissions WHERE id = ?`, [admissionId]);
      await pool.execute(`DELETE FROM beds WHERE id = ?`, [bedId]);
      await pool.execute(`DELETE FROM wards WHERE id = ?`, [wardId]);
      await pool.execute(`DELETE FROM patient_immunizations WHERE patient_id = ?`, [patientId]);
      await pool.execute(`DELETE FROM visits WHERE id = ?`, [visitId]);
      await pool.execute(`DELETE FROM patients WHERE id = ?`, [patientId]);
      await pool.execute(`DELETE FROM user_sessions WHERE user_id IN (?, ?, ?)`, [hmis1Id, hmis2Id, nurseId]);
      await pool.execute(`DELETE FROM user_roles WHERE user_id IN (?, ?, ?)`, [hmis1Id, hmis2Id, nurseId]);
      await pool.execute(`DELETE FROM users WHERE email LIKE 'p11_%@medlink.test'`);
    } catch {
      // ignore cleanup errors
    }
  });

  it('M23-R02: generates HMIS report, enforces RBAC/facility scope/SoD approval, reopen & PII-free CSV export', async () => {
    const unauth = await requestJson(server, 'POST', '/api/hmis/reports', nurseToken, {
      facility_id: facilityId, period_start: '2026-12-01', period_end: '2026-12-31',
    });
    assert.equal(unauth.status, 403);

    if (otherFacilityId) {
      const crossFac = await requestJson(server, 'POST', '/api/hmis/reports', hmis1Token, {
        facility_id: otherFacilityId, period_start: '2026-12-01', period_end: '2026-12-31',
      });
      assert.equal(crossFac.status, 403);
    }

    const gen = await requestJson(server, 'POST', '/api/hmis/reports', hmis1Token, {
      facility_id: facilityId, period_type: 'monthly', period_start: '2026-12-01', period_end: '2026-12-31',
    });
    assert.equal(gen.status, 201);
    const rep = gen.body.data;
    createdHmisIds.push(rep.id);
    assert.equal(rep.indicators.length, 8);
    assert.equal(rep.external_submission_configured, false);
    assert.equal(rep.submission_channel, 'manual_export_only');

    // Cannot export before approval
    const expBefore = await requestJson(server, 'GET', `/api/hmis/reports/${rep.id}/export?format=json`, hmis2Token);
    assert.equal(expBefore.status, 409);

    const rev = await requestJson(server, 'POST', `/api/hmis/reports/${rep.id}/review`, hmis1Token, {});
    assert.equal(rev.status, 200);
    assert.equal(rev.body.data.status, 'reviewed');

    // SoD: preparer cannot approve own HMIS report
    const selfApp = await requestJson(server, 'POST', `/api/hmis/reports/${rep.id}/approve`, hmis1Token, {});
    assert.equal(selfApp.status, 403);

    const appOk = await requestJson(server, 'POST', `/api/hmis/reports/${rep.id}/approve`, hmis2Token, {});
    assert.equal(appOk.status, 200);
    assert.equal(appOk.body.data.status, 'approved');

    // Reopen & re-approve
    const reop = await requestJson(server, 'POST', `/api/hmis/reports/${rep.id}/reopen`, hmis2Token, { reason: 'P11 correction test' });
    assert.equal(reop.status, 200);
    assert.equal(reop.body.data.status, 'draft');
    await requestJson(server, 'POST', `/api/hmis/reports/${rep.id}/review`, hmis1Token, {});
    await requestJson(server, 'POST', `/api/hmis/reports/${rep.id}/approve`, hmis2Token, {});

    const expOk = await requestJson(server, 'GET', `/api/hmis/reports/${rep.id}/export?format=json`, hmis2Token);
    assert.equal(expOk.status, 200);
    assert.ok(expOk.body.data.csv.includes('HMIS-OPD-01'));
    assert.ok(!expOk.body.data.csv.includes('Synthetic Patient'));
  });

  it('M01-R09: records & cancels immunizations and integrates directly into IPS', async () => {
    const recRes = await requestJson(server, 'POST', `/api/patients/${patientId}/immunizations`, adminToken, {
      facility_id: facilityId,
      visit_id: visitId,
      vaccine_name: 'Tetanus Toxoid',
      vaccine_code: 'TT',
      dose_number: 1,
      lot_number: 'LOT-P11',
      administered_date: '2026-12-28',
    });
    assert.equal(recRes.status, 201);
    const immId = recRes.body.data.id;

    const ips = await buildLiveIpsSummary(patientId);
    assert.equal(ips.sections.immunizations.verification_status, 'recorded');
    assert.equal(ips.sections.immunizations.items.length, 1);
    assert.equal(ips.sections.immunizations.items[0].vaccine_name, 'Tetanus Toxoid');

    const cancelRes = await requestJson(server, 'POST', `/api/patients/${patientId}/immunizations/${immId}/cancel`, adminToken, {
      cancellation_reason: 'Entered in error',
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.body.data.status, 'cancelled');
  });

  it('M01-R13 & M06-R02: verifies signed e-Rx QR token and rejects tampered token', async () => {
    const [[rx]] = await pool.execute(`SELECT qr_verification_token FROM prescriptions WHERE id = ?`, [rxId]);
    const validRes = await requestJson(server, 'GET', `/api/pharmacy/prescriptions/${rxId}/verify-qr?token=${rx.qr_verification_token}`, adminToken);
    assert.equal(validRes.status, 200);
    assert.equal(validRes.body.data.valid, true);
    assert.ok(validRes.body.data.digital_signature_hash);

    const badRes = await requestJson(server, 'GET', `/api/pharmacy/prescriptions/${rxId}/verify-qr?token=tampered_token_123`, adminToken);
    assert.equal(badRes.status, 200);
    assert.equal(badRes.body.data.valid, false);
  });

  it('M01-R15: accrues hourly inpatient bed charges without duplicate billing', async () => {
    const res1 = await requestJson(server, 'POST', `/api/operations/admissions/${admissionId}/accrue-hourly-bed-charges`, adminToken, {});
    assert.equal(res1.status, 200);
    assert.ok(res1.body.data.accrued_hours >= 3);
    assert.equal(res1.body.data.hourly_rate, 2500);

    // Calling again immediately accrues 0 additional hours (no duplicate billing)
    const res2 = await requestJson(server, 'POST', `/api/operations/admissions/${admissionId}/accrue-hourly-bed-charges`, adminToken, {});
    assert.equal(res2.status, 200);
    assert.equal(res2.body.data.accrued_hours, 0);
  });
});
