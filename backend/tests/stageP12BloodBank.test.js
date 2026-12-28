const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const app = require('../src/app');
const env = require('../src/config/env');
const { pool } = require('../src/config/db');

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

describe('MEDLINK Stage P12 — Module 3 Blood Bank Management', () => {
  let server;
  let facilityId;
  let otherFacilityId;
  let bb1Id;
  let bb2Id;
  let cashId;
  let bb1Token;
  let bb2Token;
  let cashToken;
  let patientId;
  let visitId;
  const created = { donors: [], units: [], protocols: [], storages: [], requests: [] };

  before(async () => {
    server = app.listen(0);
    const [[fac]] = await pool.execute(`SELECT id FROM facilities ORDER BY id ASC LIMIT 1`);
    facilityId = fac.id;
    const [[otherFac]] = await pool.execute(`SELECT id FROM facilities WHERE id <> ? ORDER BY id ASC LIMIT 1`, [facilityId]);
    otherFacilityId = otherFac ? otherFac.id : null;

    const suffix = Date.now().toString(36);
    const [[bbRole]] = await pool.execute(`SELECT id FROM roles WHERE name = 'blood_bank_staff' LIMIT 1`);
    const [[cashRole]] = await pool.execute(`SELECT id FROM roles WHERE name = 'cashier' LIMIT 1`);

    const [u1] = await pool.execute(
      `INSERT INTO users (full_name, email, password_hash, primary_facility_id, user_type, account_status, is_active) VALUES (?, ?, 'hash', ?, 'staff', 'active', 1)`,
      [`P12 BB1 ${suffix}`, `p12_bb1_${suffix}@medlink.test`, facilityId]
    );
    const [u2] = await pool.execute(
      `INSERT INTO users (full_name, email, password_hash, primary_facility_id, user_type, account_status, is_active) VALUES (?, ?, 'hash', ?, 'staff', 'active', 1)`,
      [`P12 BB2 ${suffix}`, `p12_bb2_${suffix}@medlink.test`, facilityId]
    );
    const [u3] = await pool.execute(
      `INSERT INTO users (full_name, email, password_hash, primary_facility_id, user_type, account_status, is_active) VALUES (?, ?, 'hash', ?, 'staff', 'active', 1)`,
      [`P12 Cash ${suffix}`, `p12_cash_${suffix}@medlink.test`, facilityId]
    );
    bb1Id = u1.insertId;
    bb2Id = u2.insertId;
    cashId = u3.insertId;
    await pool.execute(`INSERT INTO user_roles (user_id, role_id, facility_id, is_active) VALUES (?, ?, ?, 1), (?, ?, ?, 1), (?, ?, ?, 1)`, [
      bb1Id, bbRole.id, facilityId,
      bb2Id, bbRole.id, facilityId,
      cashId, cashRole.id, facilityId,
    ]);

    bb1Token = await generateAccessToken({ sub: bb1Id, id: bb1Id, email: `p12_bb1_${suffix}@medlink.test`, role: 'blood_bank_staff', facility_id: facilityId });
    bb2Token = await generateAccessToken({ sub: bb2Id, id: bb2Id, email: `p12_bb2_${suffix}@medlink.test`, role: 'blood_bank_staff', facility_id: facilityId });
    cashToken = await generateAccessToken({ sub: cashId, id: cashId, email: `p12_cash_${suffix}@medlink.test`, role: 'cashier', facility_id: facilityId });

    const [patRes] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, date_of_birth, sex, phone, blood_group, registered_facility_id)
       VALUES (?, ?, '1990-01-15', 'M', ?, 'O+', ?)`,
      [`P12PAT-${suffix}`, `P12 Recipient ${suffix}`, `0789${suffix.slice(-6)}`, facilityId]
    );
    patientId = patRes.insertId;

    const [visRes] = await pool.execute(
      `INSERT INTO visits (visit_no, patient_id, facility_id, visit_type, status, payer_type, created_by)
       VALUES (?, ?, ?, 'OPD', 'in_progress', 'self_pay', ?)`,
      [`P12VIS-${suffix}`, patientId, facilityId, bb1Id]
    );
    visitId = visRes.insertId;
  });

  after(async () => {
    if (server) server.close();
    try {
      await pool.execute(`DELETE FROM blood_transfusions WHERE facility_id = ? AND patient_id = ?`, [facilityId, patientId]);
      await pool.execute(`DELETE FROM blood_issues WHERE facility_id = ? AND patient_id = ?`, [facilityId, patientId]);
      await pool.execute(`DELETE FROM blood_crossmatches WHERE facility_id = ? AND patient_id = ?`, [facilityId, patientId]);
      if (created.requests.length > 0) {
        await pool.execute(`DELETE FROM blood_requests WHERE id IN (${created.requests.map(() => '?').join(',')})`, created.requests);
      }
      if (created.units.length > 0) {
        const ph = created.units.map(() => '?').join(',');
        await pool.execute(`DELETE FROM blood_recalls WHERE blood_unit_id IN (${ph})`, created.units);
        await pool.execute(`DELETE FROM blood_unit_tests WHERE blood_unit_id IN (${ph})`, created.units);
        await pool.execute(`DELETE FROM blood_units WHERE id IN (${ph})`, created.units);
      }
      if (created.donors.length > 0) {
        const ph = created.donors.map(() => '?').join(',');
        await pool.execute(`DELETE FROM blood_donor_screenings WHERE donor_id IN (${ph})`, created.donors);
        await pool.execute(`DELETE FROM blood_donors WHERE id IN (${ph})`, created.donors);
      }
      if (created.storages.length > 0) {
        const ph = created.storages.map(() => '?').join(',');
        await pool.execute(`DELETE FROM blood_storage_temp_logs WHERE storage_unit_id IN (${ph})`, created.storages);
        await pool.execute(`DELETE FROM blood_storage_units WHERE id IN (${ph})`, created.storages);
      }
      if (created.protocols.length > 0) {
        await pool.execute(`DELETE FROM blood_bank_protocols WHERE id IN (${created.protocols.map(() => '?').join(',')})`, created.protocols);
      }
      await pool.execute(`DELETE FROM operational_alerts WHERE alert_type IN ('blood_storage_excursion','transfusion_reaction') AND created_at >= DATE_SUB(NOW(), INTERVAL 1 HOUR)`);
      await pool.execute(`DELETE FROM visits WHERE id = ?`, [visitId]);
      await pool.execute(`DELETE FROM patients WHERE id = ?`, [patientId]);
      await pool.execute(`DELETE FROM user_sessions WHERE user_id IN (?, ?, ?)`, [bb1Id, bb2Id, cashId]);
      await pool.execute(`DELETE FROM user_roles WHERE user_id IN (?, ?, ?)`, [bb1Id, bb2Id, cashId]);
      await pool.execute(`DELETE FROM users WHERE email LIKE 'p12_%@medlink.test'`);
    } catch {
      // ignore cleanup
    }
  });

  it('enforces donor registration/deferral, fail-closed protocols, screening, SoD release, storage alerts, crossmatch, concurrent reservation, issue, transfusion & traceability', async () => {
    // 1. Unauthorized role blocked
    const unauth = await requestJson(server, 'GET', '/api/blood-bank/dashboard', cashToken);
    assert.equal(unauth.status, 403);

    // 2. Donor consent & duplicate phone check
    const noConsent = await requestJson(server, 'POST', '/api/blood-bank/donors', bb1Token, {
      facility_id: facilityId, full_name: 'No Consent', date_of_birth: '1995-01-01', sex: 'M', phone: '0781111111', consent_signed: false,
    });
    assert.equal(noConsent.status, 400);

    const phone = `0788${Date.now().toString().slice(-6)}`;
    const d1 = await requestJson(server, 'POST', '/api/blood-bank/donors', bb1Token, {
      facility_id: facilityId, full_name: 'P12 Donor One', date_of_birth: '1994-03-10', sex: 'M', phone, blood_group: 'O', rh_factor: 'positive', consent_signed: true,
    });
    assert.equal(d1.status, 201);
    const donorId = d1.body.data.id;
    created.donors.push(donorId);

    const dupDonor = await requestJson(server, 'POST', '/api/blood-bank/donors', bb1Token, {
      facility_id: facilityId, full_name: 'Dup Donor', date_of_birth: '1994-03-10', sex: 'M', phone, consent_signed: true,
    });
    assert.equal(dupDonor.status, 409);

    // 3. Defer donor -> blocked from collection -> SoD review restores eligibility
    await requestJson(server, 'POST', `/api/blood-bank/donors/${donorId}/screenings`, bb1Token, {
      hemoglobin_g_dl: 10.5, outcome: 'deferred', deferral_reason: 'Low hemoglobin',
    });
    const blockedCollect = await requestJson(server, 'POST', '/api/blood-bank/units', bb1Token, {
      donor_id: donorId, facility_id: facilityId, expiry_date: '2027-02-01',
    });
    assert.equal(blockedCollect.status, 409);

    const selfClear = await requestJson(server, 'POST', `/api/blood-bank/donors/${donorId}/deferral-review`, bb1Token, {
      eligibility_status: 'eligible', reason: 'Self clear',
    });
    assert.equal(selfClear.status, 403);
    const bb2Clear = await requestJson(server, 'POST', `/api/blood-bank/donors/${donorId}/deferral-review`, bb2Token, {
      eligibility_status: 'eligible', reason: 'Repeat Hb normal',
    });
    assert.equal(bb2Clear.status, 200);

    // 4. Storage unit & out-of-range alert
    const stRes = await requestJson(server, 'POST', '/api/blood-bank/storage-units', bb1Token, {
      facility_id: facilityId, unit_code: `FR-${Date.now().toString(36)}`, name: 'P12 Blood Fridge', min_temp_c: 2, max_temp_c: 6,
    });
    assert.equal(stRes.status, 201);
    created.storages.push(stRes.body.data.id);
    const tempExcursion = await requestJson(server, 'POST', `/api/blood-bank/storage-units/${stRes.body.data.id}/temperature`, bb1Token, {
      temperature_c: 11.5, source: 'iot_sensor',
    });
    assert.equal(tempExcursion.status, 201);
    assert.equal(tempExcursion.body.data.alert_triggered, true);

    // 5. Collect unit -> fail-closed release without approved protocol
    const u1 = await requestJson(server, 'POST', '/api/blood-bank/units', bb1Token, {
      donor_id: donorId, facility_id: facilityId, component_type: 'whole_blood', storage_unit_id: stRes.body.data.id, expiry_date: '2027-02-01',
    });
    assert.equal(u1.status, 201);
    const unitId = u1.body.data.id;
    created.units.push(unitId);

    const noProtRelease = await requestJson(server, 'POST', `/api/blood-bank/units/${unitId}/release`, bb2Token, {});
    assert.equal(noProtRelease.status, 409);

    // 6. Create & approve protocol with SoD
    const protRes = await requestJson(server, 'POST', '/api/blood-bank/protocols', bb1Token, {
      facility_id: facilityId, protocol_name: 'P12 MOH Blood Protocol', required_screening_tests: ['HIV', 'HBV'], allow_emergency_release: false,
    });
    assert.equal(protRes.status, 201);
    created.protocols.push(protRes.body.data.id);
    const selfProt = await requestJson(server, 'POST', `/api/blood-bank/protocols/${protRes.body.data.id}/approve`, bb1Token, {});
    assert.equal(selfProt.status, 403);
    const appProt = await requestJson(server, 'POST', `/api/blood-bank/protocols/${protRes.body.data.id}/approve`, bb2Token, {});
    assert.equal(appProt.status, 200);

    // 7. Missing mandatory screening blocks release; SoD collector cannot release own unit
    await requestJson(server, 'POST', `/api/blood-bank/units/${unitId}/tests`, bb1Token, {
      test_category: 'abo_rh_grouping', test_name: 'ABO/Rh', result: 'confirmed', abo_result: 'O', rh_result: 'positive',
    });
    await requestJson(server, 'POST', `/api/blood-bank/units/${unitId}/tests`, bb1Token, {
      test_category: 'infectious_screening', test_name: 'HIV', result: 'non_reactive',
    });
    const missingHbv = await requestJson(server, 'POST', `/api/blood-bank/units/${unitId}/release`, bb2Token, {});
    assert.equal(missingHbv.status, 409);

    await requestJson(server, 'POST', `/api/blood-bank/units/${unitId}/tests`, bb1Token, {
      test_category: 'infectious_screening', test_name: 'HBV', result: 'non_reactive',
    });
    const selfRelease = await requestJson(server, 'POST', `/api/blood-bank/units/${unitId}/release`, bb1Token, {});
    assert.equal(selfRelease.status, 403);
    const okRelease = await requestJson(server, 'POST', `/api/blood-bank/units/${unitId}/release`, bb2Token, {});
    assert.equal(okRelease.status, 200);
    assert.equal(okRelease.body.data.status, 'available');

    // 8. Blood requests + concurrent reservation prevention
    const req1 = await requestJson(server, 'POST', '/api/blood-bank/requests', bb1Token, {
      facility_id: facilityId, patient_id: patientId, visit_id: visitId, clinical_indication: 'Acute anemia', requested_component: 'whole_blood', requested_abo: 'O', requested_rh: 'positive', quantity_units: 1, priority: 'urgent',
    });
    const req2 = await requestJson(server, 'POST', '/api/blood-bank/requests', bb1Token, {
      facility_id: facilityId, patient_id: patientId, visit_id: visitId, clinical_indication: 'Surgery standby', requested_component: 'whole_blood', requested_abo: 'O', requested_rh: 'positive', quantity_units: 1, priority: 'routine',
    });
    assert.equal(req1.status, 201);
    assert.equal(req2.status, 201);
    created.requests.push(req1.body.data.id, req2.body.data.id);

    // Issue blocked without crossmatch
    const uncrossIssue = await requestJson(server, 'POST', `/api/blood-bank/requests/${req1.body.data.id}/issue`, bb2Token, { blood_unit_id: unitId });
    assert.equal(uncrossIssue.status, 409);

    // Concurrent reservation race: only 1 succeeds
    const [cm1, cm2] = await Promise.all([
      requestJson(server, 'POST', `/api/blood-bank/requests/${req1.body.data.id}/crossmatches`, bb1Token, { blood_unit_id: unitId, patient_sample_ref: 'SMP-1', compatibility_result: 'compatible', reserve: true }),
      requestJson(server, 'POST', `/api/blood-bank/requests/${req2.body.data.id}/crossmatches`, bb1Token, { blood_unit_id: unitId, patient_sample_ref: 'SMP-2', compatibility_result: 'compatible', reserve: true }),
    ]);
    const cmWins = [cm1, cm2].filter((r) => r.status === 201);
    const cmFails = [cm1, cm2].filter((r) => r.status === 409);
    assert.equal(cmWins.length, 1);
    assert.equal(cmFails.length, 1);
    const winningReqId = cm1.status === 201 ? req1.body.data.id : req2.body.data.id;

    // 9. Issue & duplicate issue prevention
    const issOk = await requestJson(server, 'POST', `/api/blood-bank/requests/${winningReqId}/issue`, bb2Token, { blood_unit_id: unitId });
    assert.equal(issOk.status, 201);
    const dupIss = await requestJson(server, 'POST', `/api/blood-bank/requests/${winningReqId}/issue`, bb2Token, { blood_unit_id: unitId });
    assert.equal(dupIss.status, 409);

    // 10. Transfusion + adverse reaction + full traceability
    const trfRes = await requestJson(server, 'POST', `/api/blood-bank/issues/${issOk.body.data.id}/transfusion`, bb1Token, {
      outcome: 'stopped_reaction', adverse_reaction: true, reaction_severity: 'moderate', reaction_notes: 'Febrile reaction', intervention_notes: 'Stopped transfusion & notified clinician',
    });
    assert.equal(trfRes.status, 201);

    const trace = await requestJson(server, 'GET', `/api/blood-bank/units/${unitId}/traceability`, bb1Token);
    assert.equal(trace.status, 200);
    assert.equal(trace.body.data.unit.donor_id, donorId);
    assert.equal(trace.body.data.issues.length, 1);
    assert.equal(trace.body.data.transfusions.length, 1);

    if (otherFacilityId) {
      const crossFac = await requestJson(server, 'POST', '/api/blood-bank/requests', bb1Token, {
        facility_id: otherFacilityId, patient_id: patientId, visit_id: visitId, clinical_indication: 'Test', requested_component: 'whole_blood',
      });
      assert.equal(crossFac.status, 403);
    }
  });

  it('blocks reactive/recalled units and enforces SoD on unit disposal', async () => {
    const phone = `0787${Date.now().toString().slice(-6)}`;
    const d = await requestJson(server, 'POST', '/api/blood-bank/donors', bb1Token, {
      facility_id: facilityId, full_name: 'P12 Donor Two', date_of_birth: '1993-04-04', sex: 'F', phone, consent_signed: true,
    });
    created.donors.push(d.body.data.id);

    const u = await requestJson(server, 'POST', '/api/blood-bank/units', bb1Token, {
      donor_id: d.body.data.id, facility_id: facilityId, expiry_date: '2027-03-01',
    });
    created.units.push(u.body.data.id);

    // Reactive test auto-quarantines unit and blocks release
    await requestJson(server, 'POST', `/api/blood-bank/units/${u.body.data.id}/tests`, bb1Token, {
      test_category: 'abo_rh_grouping', test_name: 'ABO/Rh', result: 'confirmed', abo_result: 'A', rh_result: 'positive',
    });
    await requestJson(server, 'POST', `/api/blood-bank/units/${u.body.data.id}/tests`, bb1Token, {
      test_category: 'infectious_screening', test_name: 'HIV', result: 'reactive',
    });
    const blockedRel = await requestJson(server, 'POST', `/api/blood-bank/units/${u.body.data.id}/release`, bb2Token, {});
    assert.equal(blockedRel.status, 409);

    // Recall & SoD disposal
    const rec = await requestJson(server, 'POST', `/api/blood-bank/units/${u.body.data.id}/recall`, bb2Token, { recall_reason: 'Reactive screening' });
    assert.equal(rec.status, 201);

    const selfDisp = await requestJson(server, 'POST', `/api/blood-bank/units/${u.body.data.id}/dispose`, bb1Token, { disposal_reason: 'Self dispose' });
    assert.equal(selfDisp.status, 403);
    const okDisp = await requestJson(server, 'POST', `/api/blood-bank/units/${u.body.data.id}/dispose`, bb2Token, { disposal_reason: 'Incinerated per biohazard protocol' });
    assert.equal(okDisp.status, 200);
    assert.equal(okDisp.body.data.status, 'discarded');
  });
});
