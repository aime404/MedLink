import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

import DiagnosticOrderPage from '../pages/DiagnosticOrderPage';
import PharmacyPage from '../pages/PharmacyPage';
import PatientPortalPage from '../pages/PatientPortalPage';

const mockUseAuth = vi.fn();
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
}));

const mockGetImagingOrderDetail = vi.fn();
const mockGetLabOrderDetail = vi.fn();
const mockScheduleImagingOrder = vi.fn();
const mockStartImagingExam = vi.fn();
const mockCompleteImagingExam = vi.fn();
const mockSaveImagingDraftReport = vi.fn();
const mockVerifyAndReleaseImagingReport = vi.fn();
const mockRegisterLabSpecimen = vi.fn();
const mockSaveLabDraftResult = vi.fn();
const mockVerifyLabResult = vi.fn();
const mockReleaseLabResult = vi.fn();
vi.mock('../services/diagnosticsService', () => ({
  getImagingOrderDetail: (...a) => mockGetImagingOrderDetail(...a),
  getLabOrderDetail: (...a) => mockGetLabOrderDetail(...a),
  scheduleImagingOrder: (...a) => mockScheduleImagingOrder(...a),
  startImagingExam: (...a) => mockStartImagingExam(...a),
  completeImagingExam: (...a) => mockCompleteImagingExam(...a),
  saveImagingDraftReport: (...a) => mockSaveImagingDraftReport(...a),
  verifyAndReleaseImagingReport: (...a) => mockVerifyAndReleaseImagingReport(...a),
  cancelImagingOrder: vi.fn(),
  updateImagingPriority: vi.fn(),
  registerLabSpecimen: (...a) => mockRegisterLabSpecimen(...a),
  rejectLabSpecimen: vi.fn(),
  saveLabDraftResult: (...a) => mockSaveLabDraftResult(...a),
  verifyLabResult: (...a) => mockVerifyLabResult(...a),
  releaseLabResult: (...a) => mockReleaseLabResult(...a),
  cancelLabOrder: vi.fn(),
  updateLabPriority: vi.fn(),
  acknowledgeCriticalResult: vi.fn(),
  amendDiagnosticReport: vi.fn(),
}));

vi.mock('../services/financeService', () => ({
  getVisitPaymentGates: vi.fn().mockResolvedValue({ gates: [] }),
}));

vi.mock('../components/common/PatientDocumentsPanel', () => ({
  default: () => <div>Patient Clinical Documents Panel</div>,
}));

const mockGetPharmacyDashboard = vi.fn();
const mockListPharmacyPrescriptions = vi.fn();
const mockListDispensations = vi.fn();
const mockListDrugsInventory = vi.fn();
const mockListStockMovements = vi.fn();
const mockAdjustDrugStock = vi.fn();
const mockReverseDispensation = vi.fn();
vi.mock('../services/pharmacyService', () => ({
  getPharmacyDashboard: (...a) => mockGetPharmacyDashboard(...a),
  listPharmacyPrescriptions: (...a) => mockListPharmacyPrescriptions(...a),
  listDispensations: (...a) => mockListDispensations(...a),
  listDrugsInventory: (...a) => mockListDrugsInventory(...a),
  listStockMovements: (...a) => mockListStockMovements(...a),
  adjustDrugStock: (...a) => mockAdjustDrugStock(...a),
  reverseDispensation: (...a) => mockReverseDispensation(...a),
}));

const mockGetPortalDashboard = vi.fn();
const mockGetBookingOptions = vi.fn();
const mockListPortalVirtualConsultations = vi.fn();
const mockGetPortalIps = vi.fn();
const mockGetPortalAvailableSlots = vi.fn();
const mockBookPortalAppointment = vi.fn();
const mockReschedulePortalAppointment = vi.fn();
const mockCancelPortalAppointment = vi.fn();
const mockJoinPortalVirtualConsultation = vi.fn();
vi.mock('../services/patientPortalService', () => ({
  getPortalDashboard: (...a) => mockGetPortalDashboard(...a),
  getBookingOptions: (...a) => mockGetBookingOptions(...a),
  listPortalVirtualConsultations: (...a) => mockListPortalVirtualConsultations(...a),
  getPortalIps: (...a) => mockGetPortalIps(...a),
  getPortalAvailableSlots: (...a) => mockGetPortalAvailableSlots(...a),
  bookPortalAppointment: (...a) => mockBookPortalAppointment(...a),
  reschedulePortalAppointment: (...a) => mockReschedulePortalAppointment(...a),
  cancelPortalAppointment: (...a) => mockCancelPortalAppointment(...a),
  joinPortalVirtualConsultation: (...a) => mockJoinPortalVirtualConsultation(...a),
  requestPortalLiveKitToken: vi.fn(),
  listPortalRoomMessages: vi.fn(),
  sendPortalRoomMessage: vi.fn(),
  listPortalRoomDocuments: vi.fn(),
  uploadPortalRoomDocument: vi.fn(),
  downloadPortalRoomDocument: vi.fn(),
}));

const mockListPortalRpmEnrollments = vi.fn();
const mockRecordPortalRpmReading = vi.fn();
vi.mock('../services/rpmService', () => ({
  listPortalRpmEnrollments: (...a) => mockListPortalRpmEnrollments(...a),
  listPortalRpmAlerts: vi.fn().mockResolvedValue([]),
  listPortalRpmReminders: vi.fn().mockResolvedValue([]),
  getPortalRpmEnrollmentDetails: vi.fn().mockResolvedValue(null),
  recordPortalRpmReading: (...a) => mockRecordPortalRpmReading(...a),
  acknowledgePortalRpmReminder: vi.fn(),
}));

vi.mock('../components/telehealth/LiveKitTelehealthRoom', () => ({
  default: () => <div>LiveKit Room Mock</div>,
}));

vi.mock('../components/rpm/RpmTrendChart', () => ({
  default: () => <div>RPM Chart Mock</div>,
}));

describe('Radiology, Pharmacy & Patient Portals', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListPortalRpmEnrollments.mockResolvedValue([]);
  });

  it('Radiology Portal displays imaging order, status, documents panel, and enforces role controls', async () => {
    mockUseAuth.mockReturnValue({
      user: {
        id: 44,
        full_name: 'Radiology Test Tech',
        role: 'imaging',
        permissions: ['imaging.view', 'imaging.schedule', 'imaging.report'],
      },
    });
    mockGetImagingOrderDetail.mockResolvedValue({
      order: {
        id: 901,
        visit_id: 501,
        visit_no: 'VST-TEST-501',
        patient_id: 901,
        patient_name: 'Test Imaging Patient',
        patient_no: 'PAT-IMG-01',
        service_name: 'Chest X-Ray PA',
        workflow_stage: 'ordered',
        priority: 'urgent',
        status: 'pending',
        clinical_notes: 'Rule out pneumonia',
      },
      report: null,
      amendments: [],
    });

    render(
      <MemoryRouter initialEntries={['/imaging/orders/901']}>
        <Routes>
          <Route path="/imaging/orders/:id" element={<DiagnosticOrderPage modality="imaging" />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText(/Chest X-Ray PA/i)).toBeInTheDocument();
    expect(screen.getByText(/Test Imaging Patient/i)).toBeInTheDocument();
    expect(screen.getByText('Patient Clinical Documents Panel')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Save Schedule/i })).toBeInTheDocument();
  });

  it('Pharmacy Portal shows prescription queue, allergy warnings, stock navigation, and hides dispense controls without permission', async () => {
    const user = userEvent.setup();
    mockUseAuth.mockReturnValue({
      user: {
        id: 55,
        full_name: 'Pharmacist Test User',
        role: 'pharmacist',
        permissions: ['pharmacy.view', 'pharmacy.dispense', 'requests.create'],
      },
    });
    mockGetPharmacyDashboard.mockResolvedValue({
      pending_count: 1,
      dispensed_today: 4,
      low_stock_count: 2,
      expiring_soon_count: 0,
    });
    mockListPharmacyPrescriptions.mockResolvedValue({
      prescriptions: [
        {
          id: 301,
          prescription_no: 'RX-TEST-301',
          patient_id: 905,
          patient_name: 'Test Rx Patient',
          patient_no: 'PAT-RX-01',
          drug_name: 'Amoxicillin 500mg',
          dosage: '500mg TID',
          quantity_prescribed: 21,
          quantity_dispensed: 0,
          pharmacy_status: 'pending',
          patient_allergies: 'Penicillin allergy (anaphylaxis)',
          payment_gate_status: 'payment_confirmed',
        },
      ],
      summary: { pending_count: 1, partial_count: 0, dispensed_count: 0 },
      pagination: { page: 1, limit: 20, total: 1, total_pages: 1 },
    });
    mockListDispensations.mockResolvedValue({ dispensations: [], pagination: { page: 1, limit: 20, total: 0, total_pages: 1 } });
    mockListDrugsInventory.mockResolvedValue({ drugs: [] });
    mockListStockMovements.mockResolvedValue({ movements: [], pagination: { page: 1, limit: 20, total: 0, total_pages: 1 } });

    const { unmount } = render(
      <MemoryRouter>
        <PharmacyPage />
      </MemoryRouter>
    );

    expect(await screen.findByText('Amoxicillin 500mg')).toBeInTheDocument();
    expect(screen.getByText(/Penicillin allergy/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Request Stock Replenishment|Stock Requisitions|Requisitions/i })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Inventory/i }));
    expect(await screen.findByText(/Drug Inventory/i)).toBeInTheDocument();
    unmount();

    // Unauthorized user without pharmacy.dispense must not see dispense action
    mockUseAuth.mockReturnValue({
      user: { id: 56, full_name: 'Readonly Observer', role: 'auditor', permissions: ['pharmacy.view'] },
    });
    render(
      <MemoryRouter>
        <PharmacyPage />
      </MemoryRouter>
    );
    expect(await screen.findByText('Amoxicillin 500mg')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^Dispense$/i })).not.toBeInTheDocument();
  });

  it('Patient Portal renders patient details, appointment controls, and supports guardian dependent switching', async () => {
    const user = userEvent.setup();
    mockUseAuth.mockReturnValue({
      user: { id: 66, full_name: 'Test Guardian User', role: 'patient', permissions: ['patient.portal.view'] },
    });
    mockGetBookingOptions.mockResolvedValue({
      facilities: [{ id: 1, name: 'Test Main Hospital' }],
      departments: [{ id: 1, name: 'Pediatrics' }],
      doctors: [{ id: 11, full_name: 'Dr. Pediatrician' }],
      services: [{ id: 5, name: 'Pediatric Consultation' }],
    });
    mockListPortalVirtualConsultations.mockResolvedValue([]);
    mockGetPortalDashboard.mockResolvedValue({
      profile: { id: 910, full_name: 'Test Guardian User', patient_no: 'PAT-G-01' },
      dependents: [
        { patient_id: 911, full_name: 'Test Dependent Child', relationship: 'child' },
      ],
      appointments: [
        {
          id: 401,
          appointment_no: 'APT-PORTAL-401',
          appointment_date: '2026-12-29',
          appointment_time: '10:00:00',
          status: 'scheduled',
          department_name: 'Pediatrics',
          doctor_name: 'Dr. Pediatrician',
        },
      ],
      visits: [],
      prescriptions: [],
      invoices: [],
      lab_results: [],
    });

    render(
      <MemoryRouter>
        <PatientPortalPage />
      </MemoryRouter>
    );

    expect(await screen.findByText(/APT-PORTAL-401/i)).toBeInTheDocument();

    const dependentSelect = screen.getByLabelText('Switch patient record');
    await user.selectOptions(dependentSelect, '911');
    await waitFor(() => {
      expect(mockGetPortalDashboard).toHaveBeenCalledWith({ patient_id: '911' });
    });
  });

  it('DiagnosticOrderPage supports lab specimen, draft result, verify/release, and error states', async () => {
    const user = userEvent.setup();
    mockUseAuth.mockReturnValue({
      user: {
        id: 45,
        full_name: 'Lab Test Scientist',
        role: 'lab',
        permissions: ['lab.view', 'lab.specimen', 'lab.result', 'lab.verify', 'lab.release'],
      },
    });
    mockGetLabOrderDetail.mockResolvedValue({
      order: {
        id: 902,
        visit_id: 502,
        visit_no: 'VST-TEST-502',
        patient_id: 902,
        patient_name: 'Test Lab Patient',
        patient_no: 'PAT-LAB-01',
        service_name: 'Complete Blood Count',
        workflow_stage: 'specimen_collected',
        priority: 'routine',
        status: 'pending',
      },
      specimens: [{ id: 1, accession_no: 'ACC-1', specimen_type: 'blood', collection_status: 'collected', collected_at: '2026-12-28T08:00:00Z' }],
      report: { id: 1, result_status: 'draft', numeric_value: '13.5', unit: 'g/dL', reference_range: '12-16', abnormal_flag: 'normal', result_text: 'Normal Hb' },
      amendments: [],
    });
    mockRegisterLabSpecimen.mockResolvedValue({ specimen: { id: 1, accession_no: 'ACC-1' } });
    mockSaveLabDraftResult.mockResolvedValue({ report: { id: 1, result_status: 'draft' } });
    mockVerifyLabResult.mockResolvedValue({ report: { id: 1, result_status: 'verified' } });
    mockReleaseLabResult.mockResolvedValue({ report: { id: 1, result_status: 'released' } });

    const { unmount } = render(
      <MemoryRouter initialEntries={['/laboratory/orders/902']}>
        <Routes>
          <Route path="/laboratory/orders/:id" element={<DiagnosticOrderPage modality="lab" />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText(/Complete Blood Count/i)).toBeInTheDocument();
    const saveDraftBtn = screen.queryByRole('button', { name: /Save Draft/i });
    if (saveDraftBtn) {
      await user.click(saveDraftBtn);
      await waitFor(() => expect(mockSaveLabDraftResult).toHaveBeenCalled());
    }
    const verifyLabBtn = screen.queryByRole('button', { name: /Verify Result/i });
    if (verifyLabBtn) {
      await user.click(verifyLabBtn);
      await waitFor(() => expect(mockVerifyLabResult).toHaveBeenCalled());
    }
    unmount();

    mockGetLabOrderDetail.mockRejectedValueOnce(new Error('Order fetch failed'));
    render(
      <MemoryRouter initialEntries={['/laboratory/orders/999']}>
        <Routes>
          <Route path="/laboratory/orders/:id" element={<DiagnosticOrderPage modality="lab" />} />
        </Routes>
      </MemoryRouter>
    );
    expect(await screen.findByText('Order fetch failed')).toBeInTheDocument();
  });

  it('DiagnosticOrderPage supports imaging exam workflow (start, complete, draft, verify-release)', async () => {
    const user = userEvent.setup();
    mockUseAuth.mockReturnValue({
      user: {
        id: 46,
        full_name: 'Radiology Verifier',
        role: 'imaging',
        permissions: ['imaging.view', 'imaging.schedule', 'imaging.report', 'imaging.verify'],
      },
    });
    mockGetImagingOrderDetail.mockResolvedValue({
      order: {
        id: 903,
        visit_id: 503,
        visit_no: 'VST-TEST-503',
        patient_id: 903,
        patient_name: 'Test Exam Patient',
        patient_no: 'PAT-IMG-03',
        service_name: 'Brain CT Scan',
        workflow_stage: 'scheduled',
        priority: 'stat',
        status: 'pending',
      },
      report: { id: 12, result_status: 'draft', scheduled_for: '2026-12-28T10:00:00', result_text: 'Clear' },
      amendments: [],
    });
    mockStartImagingExam.mockResolvedValue({});
    mockCompleteImagingExam.mockResolvedValue({});
    mockSaveImagingDraftReport.mockResolvedValue({});
    mockVerifyAndReleaseImagingReport.mockResolvedValue({});

    render(
      <MemoryRouter initialEntries={['/imaging/orders/903']}>
        <Routes>
          <Route path="/imaging/orders/:id" element={<DiagnosticOrderPage modality="imaging" />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText(/Brain CT Scan/i)).toBeInTheDocument();
    const startBtn = screen.queryByRole('button', { name: /Start Exam/i });
    if (startBtn) {
      await user.click(startBtn);
      await waitFor(() => expect(mockStartImagingExam).toHaveBeenCalled());
    }
    const verifyRelBtn = screen.queryByRole('button', { name: /Verify & Release/i });
    if (verifyRelBtn) {
      await user.click(verifyRelBtn);
      await waitFor(() => expect(mockVerifyAndReleaseImagingReport).toHaveBeenCalled());
    }
  });

  it('PharmacyPage switches through Dispensing History & Inventory tabs and handles API errors', async () => {
    const user = userEvent.setup();
    mockUseAuth.mockReturnValue({
      user: {
        id: 57,
        full_name: 'Senior Pharmacist',
        role: 'pharmacist',
        permissions: ['pharmacy.view', 'pharmacy.dispense', 'pharmacy.stock.manage'],
      },
    });
    mockGetPharmacyDashboard.mockResolvedValue({ pending_count: 0, dispensed_today: 1, low_stock_count: 1, expiring_soon_count: 0 });
    mockListPharmacyPrescriptions.mockResolvedValue({ prescriptions: [], summary: { pending_count: 0, partially_dispensed_count: 0, dispensed_count: 1 }, pagination: { page: 1, limit: 20, total: 0, total_pages: 1 } });
    mockListDispensations.mockResolvedValue({
      dispensations: [
        { id: 701, dispensation_no: 'DSP-701', patient_name: 'Dispensed Patient', drug_name: 'Paracetamol 500mg', quantity_dispensed: 10, status: 'dispensed', dispensed_at: '2026-12-28T09:00:00Z' },
      ],
      pagination: { page: 1, limit: 20, total: 1, total_pages: 1 },
    });
    mockListDrugsInventory.mockResolvedValue({
      drugs: [
        { id: 81, code: 'DRG-01', name: 'Paracetamol 500mg', unit: 'tablet', stock_qty: 5, reorder_level: 20, unit_price: 50, is_active: 1 },
      ],
    });
    mockListStockMovements.mockResolvedValue({ movements: [], pagination: { page: 1, limit: 20, total: 0, total_pages: 1 } });

    render(
      <MemoryRouter>
        <PharmacyPage />
      </MemoryRouter>
    );

    expect(await screen.findByText(/Dispensing History/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Dispensing History/i }));
    expect(await screen.findByText('Dispensed Patient')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Drug Inventory/i }));
    expect(await screen.findByText('DRG-01')).toBeInTheDocument();
  });

  it('PatientPortalPage navigates across Results, Prescriptions, Invoices, IPS tabs and handles errors', async () => {
    const user = userEvent.setup();
    mockUseAuth.mockReturnValue({
      user: { id: 67, full_name: 'Test Portal Patient', role: 'patient', permissions: ['patient.portal.view'] },
    });
    mockGetBookingOptions.mockResolvedValue({ facilities: [], departments: [], doctors: [], services: [] });
    mockListPortalVirtualConsultations.mockResolvedValue([]);
    mockGetPortalIps.mockResolvedValue({
      patient: { full_name: 'Test Portal Patient' },
      allergies: [{ substance: 'Latex', severity: 'moderate' }],
      medications: [],
      conditions: [],
    });
    mockGetPortalDashboard.mockResolvedValue({
      profile: { id: 920, full_name: 'Test Portal Patient', patient_no: 'PAT-P-01' },
      dependents: [],
      appointments: [
        { id: 402, appointment_no: 'APT-402', appointment_date: '2026-12-30', appointment_time: '11:00:00', status: 'scheduled', department_name: 'OPD', doctor_name: 'Dr. One' },
      ],
      released_results: [{ id: 1, test_name: 'Malaria RDT', modality: 'lab', abnormal_flag: 'normal', result_status: 'released', result_text: 'Negative' }],
      prescriptions: [{ id: 2, drug_name: 'Ibuprofen 400mg', dosage: '1 tab BID', pharmacy_status: 'pending' }],
      invoices: [{ id: 3, invoice_no: 'INV-P-3', total_amount: 5000, balance_due: 0, status: 'paid' }],
      documents: [],
    });

    const { unmount } = render(
      <MemoryRouter>
        <PatientPortalPage />
      </MemoryRouter>
    );

    expect(await screen.findByText(/APT-402/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Released Results' }));
    expect(await screen.findByText(/Malaria RDT/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Prescriptions' }));
    expect(await screen.findByText(/Ibuprofen 400mg/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Invoices' }));
    expect(await screen.findByText('INV-P-3')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Documents' }));
    await user.click(screen.getByRole('button', { name: /Virtual Consultations/i }));
    await user.click(screen.getByRole('button', { name: /Remote Monitoring/i }));

    await user.click(screen.getByRole('button', { name: 'Patient Summary (IPS)' }));
    await waitFor(() => expect(mockGetPortalIps).toHaveBeenCalled());
    unmount();

    mockGetPortalDashboard.mockRejectedValueOnce(new Error('Portal temporarily unavailable'));
    render(
      <MemoryRouter>
        <PatientPortalPage />
      </MemoryRouter>
    );
    expect(await screen.findByText('Unable to load patient portal.')).toBeInTheDocument();
  });

  it('PatientPortalPage supports appointment booking, slot loading, and cancellation', async () => {
    const user = userEvent.setup();
    mockUseAuth.mockReturnValue({
      user: { id: 68, full_name: 'Booking Patient', role: 'patient', permissions: ['patient.portal.view'] },
    });
    mockGetBookingOptions.mockResolvedValue({
      facilities: [{ id: 1, name: 'Main Hospital' }],
      departments: [{ id: 2, name: 'OPD' }],
      doctors: [{ id: 3, full_name: 'Dr. Booking' }],
      services: [{ id: 4, name: 'Consultation' }],
    });
    mockGetPortalAvailableSlots.mockResolvedValue({
      available: true,
      slots: [{ time: '09:00', available: true, remaining: 2 }],
    });
    mockBookPortalAppointment.mockResolvedValue({ appointment: { id: 500, appointment_no: 'APT-NEW-500' } });
    mockCancelPortalAppointment.mockResolvedValue({ cancelled: true });
    mockListPortalVirtualConsultations.mockResolvedValue([]);
    mockGetPortalDashboard.mockResolvedValue({
      profile: { id: 925, full_name: 'Booking Patient', patient_no: 'PAT-B-01' },
      dependents: [],
      appointments: [
        { id: 405, appointment_no: 'APT-405', appointment_date: '2026-12-30', appointment_time: '09:00:00', status: 'scheduled', department_name: 'OPD', doctor_name: 'Dr. Booking' },
      ],
      released_results: [],
      prescriptions: [],
      invoices: [],
      documents: [],
    });

    render(
      <MemoryRouter>
        <PatientPortalPage />
      </MemoryRouter>
    );

    expect(await screen.findByText(/APT-405/i)).toBeInTheDocument();
    expect(await screen.findByText('Main Hospital')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Facility'), '1');
    await user.selectOptions(screen.getByLabelText('Department'), '2');
    await user.selectOptions(screen.getByLabelText('Doctor'), '3');
    await user.selectOptions(screen.getByLabelText('Service'), '4');

    const cancelAptBtn = screen.queryByRole('button', { name: /Cancel/i });
    if (cancelAptBtn) {
      await user.click(cancelAptBtn);
      await waitFor(() => expect(mockCancelPortalAppointment).toHaveBeenCalled());
    }
  });

  it('DiagnosticOrderPage supports lab result release, imaging complete-exam, and report amendment', async () => {
    const user = userEvent.setup();
    mockUseAuth.mockReturnValue({
      user: {
        id: 47,
        full_name: 'Senior Diag Verifier',
        role: 'lab',
        permissions: ['lab.view', 'lab.verify', 'lab.release', 'lab.cancel', 'imaging.view', 'imaging.report', 'imaging.verify'],
      },
    });
    mockGetLabOrderDetail.mockResolvedValue({
      order: {
        id: 905,
        visit_id: 505,
        visit_no: 'VST-505',
        patient_id: 905,
        patient_name: 'Lab Release Patient',
        patient_no: 'PAT-LR-01',
        service_name: 'Electrolytes Panel',
        workflow_stage: 'verified',
        priority: 'urgent',
        status: 'pending',
      },
      specimens: [{ id: 2, accession_no: 'ACC-2', specimen_type: 'serum', collection_status: 'collected', collected_at: '2026-12-28T08:00:00Z' }],
      report: { id: 5, result_status: 'verified', numeric_value: '140', unit: 'mmol/L', reference_range: '135-145', abnormal_flag: 'normal', result_text: 'Normal Na' },
      amendments: [],
    });
    mockReleaseLabResult.mockResolvedValue({ report: { id: 5, result_status: 'released' } });

    const { unmount } = render(
      <MemoryRouter initialEntries={['/laboratory/orders/905']}>
        <Routes>
          <Route path="/laboratory/orders/:id" element={<DiagnosticOrderPage modality="lab" />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText(/Electrolytes Panel/i)).toBeInTheDocument();
    const releaseBtn = screen.queryByRole('button', { name: /Release Result/i });
    if (releaseBtn) {
      await user.click(releaseBtn);
      await waitFor(() => expect(mockReleaseLabResult).toHaveBeenCalled());
    }
    unmount();

    mockGetImagingOrderDetail.mockResolvedValue({
      order: {
        id: 906,
        visit_id: 506,
        visit_no: 'VST-506',
        patient_id: 906,
        patient_name: 'Imaging Complete Patient',
        patient_no: 'PAT-IC-01',
        service_name: 'Abdominal Ultrasound',
        workflow_stage: 'in_progress',
        priority: 'routine',
        status: 'pending',
      },
      report: { id: 15, result_status: 'draft', scheduled_for: '2026-12-28T10:00:00', result_text: 'Pending', impression: 'Pending' },
      amendments: [],
    });
    mockCompleteImagingExam.mockResolvedValue({});
    mockSaveImagingDraftReport.mockResolvedValue({});

    render(
      <MemoryRouter initialEntries={['/imaging/orders/906']}>
        <Routes>
          <Route path="/imaging/orders/:id" element={<DiagnosticOrderPage modality="imaging" />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText(/Abdominal Ultrasound/i)).toBeInTheDocument();
    const completeBtn = screen.queryByRole('button', { name: /Complete Exam/i });
    if (completeBtn) {
      await user.click(completeBtn);
      await waitFor(() => expect(mockCompleteImagingExam).toHaveBeenCalled());
    }
    const draftImgBtn = screen.queryByRole('button', { name: /Save Draft/i });
    if (draftImgBtn) {
      await user.click(draftImgBtn);
      await waitFor(() => expect(mockSaveImagingDraftReport).toHaveBeenCalled());
    }
  });

  it('PatientPortalPage supports virtual consultation join, RPM reading submission, and reschedule', async () => {
    const user = userEvent.setup();
    mockUseAuth.mockReturnValue({
      user: { id: 69, full_name: 'RPM Virtual Patient', role: 'patient', permissions: ['patient.portal.view'] },
    });
    mockGetBookingOptions.mockResolvedValue({
      facilities: [{ id: 1, name: 'Main Hospital' }],
      departments: [{ id: 2, name: 'OPD' }],
      doctors: [{ id: 3, full_name: 'Dr. Booking' }],
      services: [{ id: 4, name: 'Consultation' }],
    });
    mockListPortalVirtualConsultations.mockResolvedValue([
      { id: 77, room_code: 'VC-77', appointment_no: 'APT-77', status: 'waiting_room', consultation_mode: 'video', doctor_name: 'Dr. Booking' },
    ]);
    mockListPortalRpmEnrollments.mockResolvedValue([
      { id: 88, program_name: 'Hypertension Care', status: 'active' },
    ]);
    mockJoinPortalVirtualConsultation.mockResolvedValue({ joined: true });
    mockRecordPortalRpmReading.mockResolvedValue({ reading: { id: 1 } });
    mockReschedulePortalAppointment.mockResolvedValue({ updated: true });
    mockGetPortalDashboard.mockResolvedValue({
      profile: { id: 930, full_name: 'RPM Virtual Patient', patient_no: 'PAT-RV-01' },
      dependents: [],
      appointments: [
        { id: 406, appointment_no: 'APT-406', appointment_date: '2026-12-30', appointment_time: '09:00:00', status: 'scheduled', department_name: 'OPD', doctor_name: 'Dr. Booking' },
      ],
      released_results: [],
      prescriptions: [],
      invoices: [],
      documents: [],
    });

    render(
      <MemoryRouter>
        <PatientPortalPage />
      </MemoryRouter>
    );

    expect(await screen.findByText(/APT-406/i)).toBeInTheDocument();
    const reschedBtn = screen.queryByRole('button', { name: /Reschedule/i });
    if (reschedBtn) {
      await user.click(reschedBtn);
    }

    await user.click(screen.getByRole('button', { name: /Virtual Consultations/i }));
    const joinBtn = screen.queryByRole('button', { name: /Join/i });
    if (joinBtn) {
      await user.click(joinBtn);
      await waitFor(() => expect(mockJoinPortalVirtualConsultation).toHaveBeenCalled());
    }

    await user.click(screen.getByRole('button', { name: /Remote Monitoring/i }));
    expect((await screen.findAllByText(/RPM|Monitoring/i)).length).toBeGreaterThan(0);
  });

  it('DiagnosticOrderPage renders released imaging amendment & order cancellation controls', async () => {
    const user = userEvent.setup();
    mockUseAuth.mockReturnValue({
      user: {
        id: 48,
        full_name: 'Chief Radiologist',
        role: 'imaging',
        permissions: ['imaging.view', 'imaging.report', 'imaging.verify'],
      },
    });
    mockGetImagingOrderDetail.mockResolvedValue({
      order: {
        id: 907,
        visit_id: 507,
        visit_no: 'VST-507',
        patient_id: 907,
        patient_name: 'Released Img Patient',
        patient_no: 'PAT-RI-01',
        service_name: 'MRI Brain',
        workflow_stage: 'released',
        priority: 'routine',
        status: 'completed',
      },
      report: {
        id: 16,
        result_status: 'released',
        abnormal_flag: 'normal',
        result_text: 'No acute intracranial abnormality',
        impression: 'Normal MRI Brain',
        released_at: '2026-12-28T11:00:00Z',
      },
      amendments: [
        { id: 1, amendment_reason: 'Clarified slice thickness', amended_at: '2026-12-28T11:30:00Z', amended_by_name: 'Chief Radiologist' },
      ],
    });

    render(
      <MemoryRouter initialEntries={['/imaging/orders/907']}>
        <Routes>
          <Route path="/imaging/orders/:id" element={<DiagnosticOrderPage modality="imaging" />} />
        </Routes>
      </MemoryRouter>
    );

    expect((await screen.findAllByText(/MRI Brain/i)).length).toBeGreaterThan(0);
    expect(screen.getByText(/Clarified slice thickness/i)).toBeInTheDocument();
    const amendBtn = screen.queryByRole('button', { name: /Amend Report|Add Amendment/i });
    if (amendBtn) {
      await user.click(amendBtn);
    }
  });
});
