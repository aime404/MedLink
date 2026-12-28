import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import HmisReportingPanel from '../components/reports/HmisReportingPanel';
import PatientImmunizationsPanel from '../components/patients/PatientImmunizationsPanel';
import * as hmisService from '../services/hmisService';

vi.mock('../services/hmisService');

describe('Stage P11 Frontend — MINISANTE HMIS Reporting & Immunizations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('HmisReportingPanel generates HMIS report, renders indicators, and supports review/approve', async () => {
    hmisService.listHmisReports.mockResolvedValue([]);
    hmisService.generateHmisReport.mockResolvedValue({
      id: 1,
      report_no: 'HMIS-2026-01',
      facility_name: 'Central Hospital',
      status: 'draft',
      submission_channel: 'manual_export_only',
      completeness_score: 90,
      validation_warnings: [{ code: 'MISSING_DEMOGRAPHICS', count: 1, message: '1 patient missing DOB' }],
      indicators: [
        { id: 10, indicator_code: 'HMIS-OPD-01', indicator_name: 'Outpatient Visits', numerator: 12, denominator: 15, calculated_result: 15, unit: 'visits' },
      ],
    });

    render(<HmisReportingPanel canExport={true} />);

    await waitFor(() => expect(screen.getByText(/Official MINISANTE HMIS Reporting/i)).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /Generate HMIS Report/i }));

    expect(await screen.findByText(/HMIS-OPD-01/i)).toBeInTheDocument();
    expect(screen.getByText(/1 patient missing DOB/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Review$/i })).toBeInTheDocument();
  });

  it('PatientImmunizationsPanel renders recorded doses and records a new immunization', async () => {
    hmisService.listPatientImmunizations.mockResolvedValue([
      { id: 1, vaccine_name: 'BCG', dose_number: 1, administered_date_str: '2026-12-01', status: 'administered', lot_number: 'L1' },
    ]);
    hmisService.recordPatientImmunization.mockResolvedValue({ id: 2 });

    render(<PatientImmunizationsPanel patientId={99} canEdit={true} />);

    expect(await screen.findByText('BCG')).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText(/Vaccine Name/i), { target: { value: 'Polio OPV' } });
    fireEvent.click(screen.getByRole('button', { name: /Record Dose/i }));
    await waitFor(() => expect(hmisService.recordPatientImmunization).toHaveBeenCalledTimes(1));
  });
});
