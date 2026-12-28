import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import {
  PatientBillingSelfServiceSection,
  PatientCustomerFeedbackSection,
} from '../components/portal/PatientBillingAndFeedbackPanel';
import CustomerFeedbackPage from '../pages/CustomerFeedbackPage';
import * as fbSvc from '../services/feedbackAndBillingPortalService';

vi.mock('../services/feedbackAndBillingPortalService');

describe('Stage P14 Frontend — Customer Feedback & Patient Billing Self-Service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('PatientBillingSelfServiceSection displays patient vs insurer balances, pending amounts, and submits inquiries', async () => {
    fbSvc.getPortalBillingOverview.mockResolvedValue({
      invoices: [
        {
          id: 1,
          invoice_no: 'INV-100',
          total_amount: 10000,
          patient_amount: 3000,
          insurance_amount: 7000,
          approved_patient_paid: 1000,
          pending_approval_amount: 1500,
          outstanding_patient_balance: 2000,
          status: 'partial',
        },
      ],
      payments: [
        { id: 5, invoice_no: 'INV-100', amount: 1000, method: 'momo', approval_status: 'approved', status_explanation: 'Verified', receipt_available: true },
      ],
      inquiries: [],
    });
    fbSvc.submitPortalBillingInquiry.mockResolvedValue({ inquiry_no: 'BINQ-1' });

    render(<PatientBillingSelfServiceSection />);

    const invMatches = await screen.findAllByText('INV-100');
    expect(invMatches.length).toBeGreaterThan(0);
    expect(screen.getByText('2000.00')).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText(/Subject/i), { target: { value: 'Billing check' } });
    fireEvent.change(screen.getByPlaceholderText(/Describe your billing question/i), { target: { value: 'Please check split' } });
    fireEvent.click(screen.getByRole('button', { name: /Submit Billing Inquiry/i }));
    await waitFor(() => expect(fbSvc.submitPortalBillingInquiry).toHaveBeenCalledTimes(1));
  });

  it('PatientCustomerFeedbackSection & CustomerFeedbackPage submit and manage feedback', async () => {
    fbSvc.listMyPortalFeedback.mockResolvedValue([]);
    fbSvc.submitPortalFeedback.mockResolvedValue({ reference_no: 'FB-999' });

    render(<PatientCustomerFeedbackSection />);
    fireEvent.click(screen.getByRole('button', { name: /Submit Feedback/i }));
    expect(await screen.findByText(/FB-999/i)).toBeInTheDocument();

    fbSvc.listStaffFeedbackQueue.mockResolvedValue([
      { id: 1, reference_no: 'FB-999', rating: 'Poor', service_category: 'reception', patient_display: 'Anonymous', problem_description: 'Slow queue', status: 'New' },
    ]);
    fbSvc.getFeedbackReport.mockResolvedValue({ summary: { total_feedback: 1, excellent_count: 0, good_count: 0, poor_count: 1, unresolved_count: 1 } });

    render(<CustomerFeedbackPage />);
    expect(await screen.findByText(/Slow queue/i)).toBeInTheDocument();
  });
});
