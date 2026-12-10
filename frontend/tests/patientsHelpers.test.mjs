import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatPatientAddress,
  hasClinicalAlerts,
  isDemoPatient,
  summarizeHistoryCounts,
  validateInsuranceCapture,
  validateEmergencyContactInput,
  validatePatientFormInput,
} from '../src/utils/patientsHelpers.js';

describe('patientsHelpers — Patient Management frontend validation and formatting', () => {
  it('validates registration form fields including future DOB guard and optional emergency contact', () => {
    assert.equal(
      validatePatientFormInput({
        full_name: 'Aline Mukamana',
        sex: 'F',
        date_of_birth: '1991-04-12',
        national_id: '1199170012345001',
        phone: '+250788100101',
        emergency_contact: {
          full_name: 'Emmanuel Habimana',
          relationship: 'Spouse',
          phone: '+250788100199',
        },
      }),
      null
    );

    assert.ok(
      validatePatientFormInput({
        full_name: 'A',
        sex: 'F',
        date_of_birth: '1991-04-12',
      })
    );
    assert.ok(
      validatePatientFormInput({
        full_name: 'Valid Name',
        sex: 'F',
        date_of_birth: '2099-05-01',
      })
    );
    assert.ok(
      validatePatientFormInput({
        full_name: 'Valid Name',
        sex: 'F',
        date_of_birth: '1995-05-01',
        emergency_contact: {
          full_name: 'Contact Name',
          relationship: 'Parent',
          phone: '', // missing phone when contact fields started
        },
      })
    );
  });

  it('validates emergency contacts independently', () => {
    assert.equal(
      validateEmergencyContactInput({
        full_name: 'Claudine Uwase',
        relationship: 'Mother',
        phone: '+250788300303',
      }),
      null
    );
    assert.ok(validateEmergencyContactInput({ full_name: 'C', relationship: 'Mother', phone: '+250788300303' }));
    assert.ok(validateEmergencyContactInput({ full_name: 'Claudine', relationship: '', phone: '+250788300303' }));
  });

  it('requires explicit coverage confirmation and validates insured patient details', () => {
    assert.ok(validateInsuranceCapture({ coverage_mode: 'none' }));
    assert.equal(validateInsuranceCapture({ coverage_mode: 'none', confirmed: true }), null);
    assert.match(
      validateInsuranceCapture({
        coverage_mode: 'existing',
        confirmed: true,
        insurer_id: '1',
        card_number: 'CARD-1',
        plan_id: '2',
        relationship_to_principal: 'self',
      }),
      /Select an existing patient policy/
    );
    assert.ok(
      validateInsuranceCapture({
        coverage_mode: 'new',
        confirmed: true,
        insurer_id: '1',
        card_number: 'CARD-1',
        relationship_to_principal: 'child',
        eligibility_status: 'pending',
      })
    );
    assert.ok(
      validateInsuranceCapture({
        coverage_mode: 'existing',
        confirmed: true,
        insurer_id: '1',
        policy_id: '8',
        plan_id: '2',
        card_number: 'CARD-1',
        relationship_to_principal: 'child',
        eligibility_status: 'pending',
        valid_from: '2026-03-01',
        valid_to: '2026-02-01',
      })
    );
    assert.equal(
      validateInsuranceCapture({
        coverage_mode: 'new',
        confirmed: true,
        insurer_id: '1',
        plan_id: '2',
        card_number: 'CARD-1',
        policy_number: 'MEM-1',
        principal_member_number: 'PRIN-1',
        relationship_to_principal: 'child',
        dependant_number: 'BEN-1',
        eligibility_status: 'pending',
      }),
      null
    );
  });

  it('formats Rwanda administrative addresses, clinical alerts, demo badges, and history counts', () => {
    assert.equal(
      formatPatientAddress({ district: 'Gasabo', sector: 'Remera', cell: 'Rukiri I', village: '' }),
      'Gasabo / Remera / Rukiri I'
    );
    assert.equal(formatPatientAddress({}), '—');

    assert.equal(isDemoPatient({ patient_no: 'PAT-DEMO-0001' }), true);
    assert.equal(isDemoPatient({ patient_no: 'PAT-2026-AABBCC' }), false);

    assert.equal(hasClinicalAlerts({ allergies: 'Penicillin' }), true);
    assert.equal(hasClinicalAlerts({ allergies: 'None reported [DEMO DATA]' }), false);

    assert.deepEqual(
      summarizeHistoryCounts({
        visits: [{ id: 1 }],
        appointments: [{ id: 1 }, { id: 2 }],
        invoices: [],
      }),
      {
        visits: 1,
        triage: 0,
        appointments: 2,
        admissions: 0,
        prescriptions: 0,
        serviceOrders: 0,
        insurances: 0,
        documents: 0,
        invoices: 0,
      }
    );
  });
});
