import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import BloodBankPage from '../pages/BloodBankPage';
import * as bloodBankService from '../services/bloodBankService';

vi.mock('../services/bloodBankService');
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 1, full_name: 'BB Officer', role: 'blood_bank_staff', permissions: ['bloodbank.view', 'bloodbank.manage', 'bloodbank.approve'] },
  }),
}));

describe('Stage P12 Frontend — Blood Bank Management Workspace', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    bloodBankService.getBloodBankDashboard.mockResolvedValue({
      units: { total_units: 5, available_units: 2, quarantine_testing_units: 3, reserved_units: 0 },
      requests: { pending_requests: 1, urgent_open_requests: 1 },
      transfusions: { total_transfusions: 1, adverse_reactions: 0 },
    });
    bloodBankService.listBloodDonors.mockResolvedValue([
      { id: 1, donor_no: 'DNR-1', full_name: 'Donor One', blood_group: 'O', rh_factor: 'positive', eligibility_status: 'eligible', total_donations: 1 },
    ]);
    bloodBankService.listBloodUnits.mockResolvedValue([
      { id: 10, unit_no: 'BBU-10', donor_name: 'Donor One', abo_group: 'O', rh_factor: 'positive', component_type: 'whole_blood', expiry_date_str: '2027-02-01', status: 'available' },
    ]);
    bloodBankService.listBloodRequests.mockResolvedValue([]);
    bloodBankService.listBloodStorageUnits.mockResolvedValue([]);
    bloodBankService.listBloodProtocols.mockResolvedValue([]);
  });

  it('renders Blood Bank dashboard, protocol configuration warning, and tabs', async () => {
    render(
      <MemoryRouter>
        <BloodBankPage />
      </MemoryRouter>
    );

    expect(await screen.findByText(/Blood Bank Management/i)).toBeInTheDocument();
    expect(await screen.findByText(/Configuration Required:/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Donors & Screening/i }));
    expect(await screen.findByText('DNR-1')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Collection, Testing & Release/i }));
    expect(await screen.findByText('BBU-10')).toBeInTheDocument();
  });
});
