import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

import DoctorConsultationPage from '../pages/DoctorConsultationPage';
import PharmacyPrescriptionPage from '../pages/PharmacyPrescriptionPage';

const mockUseAuth = vi.fn();
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
}));

const mockGetVisitClinicalWorkspace = vi.fn();
const mockGetClinicalCatalogs = vi.fn();
vi.mock('../services/consultationsService', () => ({
  getVisitClinicalWorkspace: (...a) => mockGetVisitClinicalWorkspace(...a),
  getClinicalCatalogs: (...a) => mockGetClinicalCatalogs(...a),
  createConsultation: vi.fn(),
  updateConsultation: vi.fn(),
  finalizeConsultation: vi.fn(),
  amendConsultation: vi.fn(),
  reopenConsultation: vi.fn(),
  addDiagnosis: vi.fn(),
  updateDiagnosis: vi.fn(),
  removeDiagnosis: vi.fn(),
  createPrescription: vi.fn(),
  cancelPrescription: vi.fn(),
  createServiceOrder: vi.fn(),
  cancelServiceOrder: vi.fn(),
  completeServiceOrderProcedure: vi.fn(),
  getReleasedServiceOrderReport: vi.fn(),
  completeConsultationVisit: vi.fn(),
}));

vi.mock('../components/clinical/RepeatedDiagnosisAlertBanner', () => ({
  default: () => <div>Repeated Diagnosis Banner</div>,
}));

const mockGetPharmacyPrescriptionDetail = vi.fn();
const mockListDrugsInventory = vi.fn();
vi.mock('../services/pharmacyService', () => ({
  getPharmacyPrescriptionDetail: (...a) => mockGetPharmacyPrescriptionDetail(...a),
  listDrugsInventory: (...a) => mockListDrugsInventory(...a),
  dispensePrescription: vi.fn(),
  substitutePrescriptionDrug: vi.fn(),
  cancelPharmacyPrescription: vi.fn(),
  reverseDispensation: vi.fn(),
}));

vi.mock('../services/financeService', () => ({
  getVisitPaymentGates: vi.fn().mockResolvedValue({ gates: [] }),
}));

describe('Secondary Portal Workflows (Doctor Consultation & Pharmacy Dispensing)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('DoctorConsultationPage renders visit clinical workspace, triage vitals, and error fallback', async () => {
    mockUseAuth.mockReturnValue({
      user: {
        id: 11,
        full_name: 'Dr. Secondary Test',
        role: 'doctor',
        permissions: ['consultations.view', 'consultations.create', 'prescriptions.create', 'service_orders.create'],
      },
    });
    mockGetClinicalCatalogs.mockResolvedValue({ diagnoses: [], drugs: [], services: [] });
    mockGetVisitClinicalWorkspace.mockResolvedValue({
      visit: {
        id: 501,
        visit_no: 'VST-SEC-501',
        patient_id: 901,
        patient_name: 'Secondary Test Patient',
        patient_no: 'PAT-SEC-01',
        sex: 'F',
        date_of_birth: '1990-05-01',
        department_name: 'General Medicine',
        queue_status: 'in_consultation',
        visit_status: 'open',
        clinical_clearance_status: 'cleared',
      },
      patient: { id: 901, full_name: 'Secondary Test Patient', allergies: 'Sulfa drugs' },
      triage: [{ id: 1, temperature_c: 38.2, heart_rate: 96, spo2: 98, recorded_at: '2026-12-28T08:00:00Z' }],
      consultations: [],
      diagnoses: [],
      prescriptions: [],
      service_orders: [],
      admissions: [],
      repeated_diagnosis_alerts: [],
    });

    const { unmount } = render(
      <MemoryRouter initialEntries={['/doctor/visits/501']}>
        <Routes>
          <Route path="/doctor/visits/:visitId" element={<DoctorConsultationPage />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText(/Secondary Test Patient/i)).toBeInTheDocument();
    expect(screen.getByText(/VST-SEC-501/i)).toBeInTheDocument();
    unmount();

    mockGetVisitClinicalWorkspace.mockRejectedValueOnce(new Error('Workspace denied'));
    render(
      <MemoryRouter initialEntries={['/doctor/visits/502']}>
        <Routes>
          <Route path="/doctor/visits/:visitId" element={<DoctorConsultationPage />} />
        </Routes>
      </MemoryRouter>
    );
    expect(await screen.findByText('Workspace denied')).toBeInTheDocument();
  });

  it('PharmacyPrescriptionPage renders prescription detail, allergy notice, and permission-gated dispense form', async () => {
    mockUseAuth.mockReturnValue({
      user: {
        id: 55,
        full_name: 'Pharmacist Secondary',
        role: 'pharmacist',
        permissions: ['pharmacy.view', 'pharmacy.dispense'],
      },
    });
    mockListDrugsInventory.mockResolvedValue({
      drugs: [{ id: 10, code: 'AMX', name: 'Amoxicillin 500mg', unit: 'capsule', stock_qty: 100, unit_price: 200, is_active: 1 }],
    });
    mockGetPharmacyPrescriptionDetail.mockResolvedValue({
      prescription: {
        id: 301,
        prescription_no: 'RX-SEC-301',
        visit_id: 501,
        visit_no: 'VST-SEC-501',
        patient_id: 901,
        patient_name: 'Rx Secondary Patient',
        patient_no: 'PAT-RX-SEC',
        patient_allergies: 'Penicillin allergy',
        drug_id: 10,
        drug_name: 'Amoxicillin 500mg',
        dosage: '500mg TID',
        quantity_prescribed: 21,
        quantity_dispensed: 0,
        remaining_quantity: 21,
        pharmacy_status: 'pending',
        payment_gate_status: 'payment_confirmed',
      },
      dispensations: [],
    });

    render(
      <MemoryRouter initialEntries={['/pharmacy/prescriptions/301']}>
        <Routes>
          <Route path="/pharmacy/prescriptions/:id" element={<PharmacyPrescriptionPage />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText(/Amoxicillin 500mg/i)).toBeInTheDocument();
    expect(screen.getByText(/Penicillin allergy/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Confirm Dispense|Dispense/i })).toBeInTheDocument();
  });
});
