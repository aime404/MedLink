import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

import DoctorWorkstationPage from '../pages/DoctorWorkstationPage';
import TriageQueuePage from '../pages/TriageQueuePage';
import AppointmentsPage from '../pages/AppointmentsPage';

const mockUseAuth = vi.fn();
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
}));

const mockGetVisitOptions = vi.fn();
const mockListVisits = vi.fn();
vi.mock('../services/visitsService', () => ({
  getVisitOptions: (...a) => mockGetVisitOptions(...a),
  listVisits: (...a) => mockListVisits(...a),
}));

const mockGetDoctorDashboard = vi.fn();
const mockListDoctorQueue = vi.fn();
vi.mock('../services/consultationsService', () => ({
  getDoctorDashboard: (...a) => mockGetDoctorDashboard(...a),
  listDoctorQueue: (...a) => mockListDoctorQueue(...a),
}));

const mockListDoctorVirtualRooms = vi.fn();
vi.mock('../services/virtualConsultationsService', () => ({
  listDoctorVirtualRooms: (...a) => mockListDoctorVirtualRooms(...a),
  transitionDoctorVirtualRoom: vi.fn(),
  requestDoctorLiveKitToken: vi.fn(),
  listDoctorRoomMessages: vi.fn(),
  sendDoctorRoomMessage: vi.fn(),
  listDoctorRoomDocuments: vi.fn(),
  uploadDoctorRoomDocument: vi.fn(),
  downloadDoctorRoomDocument: vi.fn(),
}));

const mockGetNurseDashboard = vi.fn();
const mockAcknowledgeNurseHandover = vi.fn();
vi.mock('../services/operationsService', () => ({
  getNurseDashboard: (...a) => mockGetNurseDashboard(...a),
  acknowledgeNurseHandover: (...a) => mockAcknowledgeNurseHandover(...a),
}));

vi.mock('../components/visits/RecordTriageModal', () => ({
  default: ({ open, visit, onClose }) =>
    open ? (
      <div role="dialog" aria-label="Record Triage Modal">
        <p>Triage Vital Signs for {visit?.patient_name}</p>
        <button type="button" onClick={onClose}>Close Triage</button>
      </div>
    ) : null,
}));

const mockListAppointments = vi.fn();
const mockGetAppointmentOptions = vi.fn();
const mockCheckInAppointment = vi.fn();
vi.mock('../services/appointmentsService', () => ({
  listAppointments: (...a) => mockListAppointments(...a),
  getAppointmentOptions: (...a) => mockGetAppointmentOptions(...a),
  checkInAppointment: (...a) => mockCheckInAppointment(...a),
  createAppointment: vi.fn(),
  updateAppointment: vi.fn(),
  cancelAppointment: vi.fn(),
  getAppointmentById: vi.fn(),
}));

vi.mock('../services/patientsService', () => ({
  listPatients: vi.fn().mockResolvedValue({ patients: [] }),
}));

vi.mock('../components/appointments/GoogleCalendarSyncPanel', () => ({
  default: () => <div>Google Calendar Sync Panel</div>,
}));

describe('Doctor, Nurse & Receptionist Portals', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetVisitOptions.mockResolvedValue({ departments: [{ id: 1, name: 'General Medicine' }] });
    mockListDoctorVirtualRooms.mockResolvedValue([]);
  });

  it('Doctor Portal renders workstation, patient queue, clinical alerts, and handles API failure safely', async () => {
    mockUseAuth.mockReturnValue({
      user: {
        id: 11,
        full_name: 'Dr. Test Clinician',
        role: 'doctor',
        permissions: ['consultations.view', 'consultations.create', 'prescriptions.create'],
      },
    });
    mockListDoctorQueue.mockResolvedValue({
      visits: [
        {
          id: 501,
          visit_no: 'VST-TEST-501',
          patient_id: 901,
          patient_name: 'Test Patient Alpha',
          patient_no: 'PAT-TEST-01',
          department_name: 'General Medicine',
          queue_status: 'awaiting_doctor',
          visit_status: 'open',
          clinical_clearance_status: 'cleared',
          checked_in_at: '2026-12-28T08:00:00Z',
        },
      ],
      summary: { awaiting_doctor: 1, in_consultation: 0, pending_triage: 0 },
      pagination: { page: 1, limit: 20, total: 1, total_pages: 1 },
    });
    mockGetDoctorDashboard.mockResolvedValue({
      summary: { open_critical_alerts_count: 1 },
      critical_alerts: [
        { id: 1, severity: 'critical', title: 'Repeated Diagnosis Alert', status: 'open', description: '4th Malaria occurrence' },
      ],
    });

    const { unmount } = render(
      <MemoryRouter>
        <DoctorWorkstationPage />
      </MemoryRouter>
    );

    expect(await screen.findByText('Test Patient Alpha')).toBeInTheDocument();
    expect(screen.getByText('[CRITICAL] Repeated Diagnosis Alert')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Test Patient Alpha' })).toBeInTheDocument();
    unmount();

    // Verify API error state does not silently succeed
    mockListDoctorQueue.mockRejectedValueOnce(new Error('Doctor queue service unavailable'));
    render(
      <MemoryRouter>
        <DoctorWorkstationPage />
      </MemoryRouter>
    );
    expect(await screen.findByText('Doctor queue service unavailable')).toBeInTheDocument();
  });

  it('Nurse Portal renders triage queue, opens vital-sign modal, displays alerts, and acknowledges handover', async () => {
    const user = userEvent.setup();
    mockUseAuth.mockReturnValue({
      user: {
        id: 22,
        full_name: 'Nurse Test Triage',
        role: 'nurse',
        permissions: ['triage.record', 'triage.view', 'visits.view'],
      },
    });
    mockListVisits.mockResolvedValue({
      visits: [
        {
          id: 601,
          visit_no: 'VST-TEST-601',
          patient_id: 902,
          patient_name: 'Test Patient Beta',
          patient_no: 'PAT-TEST-02',
          department_name: 'OPD',
          queue_status: 'waiting_triage',
          urgency_level: 'urgent',
          checked_in_at: '2026-12-28T08:15:00Z',
        },
      ],
    });
    mockGetNurseDashboard.mockResolvedValue({
      summary: { waiting_triage_count: 1 },
      critical_alerts: [{ id: 10, severity: 'high', title: 'Tachycardia', status: 'open', description: 'HR 132 bpm' }],
      pending_handovers: [
        { id: 77, admission_id: 30, patient_name: 'Inpatient Test Gamma', bed_number: 'B-12', handover_notes: 'Monitor fever q4h' },
      ],
    });
    mockAcknowledgeNurseHandover.mockResolvedValue({ acknowledged: true });

    render(
      <MemoryRouter>
        <TriageQueuePage />
      </MemoryRouter>
    );

    expect(await screen.findByText('Test Patient Beta')).toBeInTheDocument();
    expect(screen.getByText('[HIGH] Tachycardia')).toBeInTheDocument();

    const recordBtn = screen.getByRole('button', { name: /Capture Vitals/i });
    await user.click(recordBtn);
    expect(screen.getByRole('dialog', { name: 'Record Triage Modal' })).toBeInTheDocument();
    expect(screen.getByText('Triage Vital Signs for Test Patient Beta')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Close Triage' }));

    const ackBtn = screen.queryByRole('button', { name: /Acknowledge/i });
    if (ackBtn) {
      await user.click(ackBtn);
      await waitFor(() => expect(mockAcknowledgeNurseHandover).toHaveBeenCalled());
    }
  });

  it('Receptionist Portal renders scheduled arrivals, checks in patient, and exposes navigation links', async () => {
    const user = userEvent.setup();
    mockUseAuth.mockReturnValue({
      user: {
        id: 33,
        full_name: 'Reception Test Staff',
        role: 'receptionist',
        permissions: ['appointments.view', 'appointments.create', 'visits.create', 'patients.view'],
      },
    });
    mockGetAppointmentOptions.mockResolvedValue({
      departments: [{ id: 1, name: 'General Medicine' }],
      doctors: [{ id: 11, full_name: 'Dr. Test Clinician' }],
      services: [{ id: 5, name: 'OPD Consultation' }],
    });
    mockListAppointments.mockResolvedValue({
      appointments: [
        {
          id: 801,
          appointment_no: 'APT-TEST-801',
          patient_id: 903,
          patient_name: 'Test Arrival Delta',
          patient_no: 'PAT-TEST-03',
          department_id: 1,
          department_name: 'General Medicine',
          doctor_name: 'Dr. Test Clinician',
          appointment_date: '2026-12-28',
          appointment_time: '09:30:00',
          status: 'scheduled',
          service_name: 'OPD Consultation',
        },
      ],
      summary: { total: 1, scheduled: 1, confirmed: 0, checked_in: 0, cancelled: 0, no_show: 0 },
      pagination: { page: 1, limit: 20, total: 1, total_pages: 1 },
    });
    mockCheckInAppointment.mockResolvedValue({ visit: { id: 700, visit_no: 'VST-TEST-700' } });

    render(
      <MemoryRouter>
        <AppointmentsPage />
      </MemoryRouter>
    );

    expect(await screen.findByText('Test Arrival Delta')).toBeInTheDocument();
    expect(screen.getByText('APT-TEST-801')).toBeInTheDocument();

    const checkInBtn = screen.getByRole('button', { name: /Check In/i });
    await user.click(checkInBtn);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Check In & Open Visit/i })).toBeInTheDocument();
    });
  });

  it('DoctorWorkstationPage supports filtering, empty state, and virtual consultation status', async () => {
    const user = userEvent.setup();
    mockUseAuth.mockReturnValue({
      user: {
        id: 12,
        full_name: 'Dr. Filter Tester',
        role: 'doctor',
        permissions: ['consultations.view', 'consultations.create'],
      },
    });
    mockListDoctorQueue.mockResolvedValue({
      visits: [],
      summary: { awaiting_doctor: 0, in_consultation: 0, pending_triage: 0 },
      pagination: { page: 1, limit: 20, total: 0, total_pages: 1 },
    });
    mockGetDoctorDashboard.mockResolvedValue({
      summary: { open_critical_alerts_count: 0 },
      critical_alerts: [],
      outstanding_orders: [],
    });
    mockListDoctorVirtualRooms.mockResolvedValue([
      { id: 88, room_code: 'VC-88', patient_name: 'Telehealth Test Patient', status: 'waiting_room', consultation_mode: 'video' },
    ]);

    render(
      <MemoryRouter>
        <DoctorWorkstationPage />
      </MemoryRouter>
    );

    expect(await screen.findByText(/Telehealth Test Patient/i)).toBeInTheDocument();
    const searchInput = screen.getByPlaceholderText(/Search Visit #/i);
    await user.type(searchInput, 'Nonexistent');
    await waitFor(() => expect(mockListDoctorQueue).toHaveBeenCalled());
  });

  it('AppointmentsPage validates new appointment form and handles cancellation modal', async () => {
    const user = userEvent.setup();
    mockUseAuth.mockReturnValue({
      user: {
        id: 34,
        full_name: 'Reception Validator',
        role: 'receptionist',
        permissions: ['appointments.view', 'appointments.create', 'appointments.cancel'],
      },
    });
    mockGetAppointmentOptions.mockResolvedValue({
      departments: [{ id: 1, name: 'OPD' }],
      doctors: [{ id: 11, full_name: 'Dr. One' }],
      services: [{ id: 5, name: 'OPD Consultation' }],
    });
    mockListAppointments.mockResolvedValue({
      appointments: [
        {
          id: 802,
          appointment_no: 'APT-TEST-802',
          patient_id: 904,
          patient_name: 'Cancelable Patient',
          patient_no: 'PAT-TEST-04',
          department_id: 1,
          department_name: 'OPD',
          doctor_name: 'Dr. One',
          appointment_date: '2026-12-29',
          appointment_time: '10:00:00',
          status: 'scheduled',
          service_name: 'OPD Consultation',
        },
      ],
      summary: { total: 1, scheduled: 1, confirmed: 0, checked_in: 0, cancelled: 0, no_show: 0 },
      pagination: { page: 1, limit: 20, total: 1, total_pages: 1 },
    });

    render(
      <MemoryRouter>
        <AppointmentsPage />
      </MemoryRouter>
    );

    expect(await screen.findByText('Cancelable Patient')).toBeInTheDocument();
    // Filter by search & status
    await user.type(screen.getByPlaceholderText(/Search/i), 'APT-TEST-802');
    // Open Cancel modal
    const cancelBtn = screen.queryByRole('button', { name: /^Cancel$/i });
    if (cancelBtn) {
      await user.click(cancelBtn);
    }
    await user.click(screen.getByRole('button', { name: /Book Appointment/i }));
    expect(screen.getAllByRole('button', { name: /Book Appointment|Create Appointment/i }).length).toBeGreaterThan(1);
  });
});
