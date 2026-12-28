import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import {
  PharmacyBatchesAndRecallsTab,
  PharmacyPosTab,
} from '../components/pharmacy/PharmacyStageP10Panels';
import StockTransfersAndReorderPanel from '../components/requests/StockTransfersAndReorderPanel';
import * as pharmacyService from '../services/pharmacyService';
import * as reqService from '../services/requestsRequisitionsService';

vi.mock('../services/pharmacyService');
vi.mock('../services/requestsRequisitionsService');

describe('Stage P10 Frontend — Pharmacy POS, FEFO Batches & Stock Transfers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('PharmacyPosTab filters OTC products, calculates discounted total, and submits POS sale', async () => {
    pharmacyService.listPosSales.mockResolvedValue([]);
    pharmacyService.createPosSale.mockResolvedValue({
      sale_no: 'POS-100',
      receipt_no: 'RCP-100',
      total_amount: '2500.00',
    });

    const drugs = [
      { id: 1, name: 'Paracetamol OTC', unit: 'box', unit_price: 1500, stock_qty: 20, requires_prescription: 0, is_active: 1 },
      { id: 2, name: 'Amoxicillin Rx', unit: 'pack', unit_price: 3000, stock_qty: 10, requires_prescription: 1, is_active: 1 },
    ];

    render(<PharmacyPosTab drugs={drugs} canSell={true} canApproveReturn={true} />);

    await waitFor(() => expect(screen.getByText(/Walk-In OTC Point of Sale/i)).toBeInTheDocument());
    expect(screen.getByText(/Paracetamol OTC/i)).toBeInTheDocument();
    expect(screen.queryByText(/Amoxicillin Rx/i)).not.toBeInTheDocument();

    const selects = screen.getAllByRole('combobox');
    fireEvent.change(selects[0], { target: { value: '1' } });
    const inputs = screen.getAllByRole('spinbutton');
    fireEvent.change(inputs[0], { target: { value: '2' } });
    fireEvent.change(inputs[1], { target: { value: '500' } });

    expect(screen.getByText(/2500.00 RWF/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Complete OTC Sale/i }));
    await waitFor(() => expect(pharmacyService.createPosSale).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/POS-100 completed/i)).toBeInTheDocument();
  });

  it('PharmacyBatchesAndRecallsTab renders FEFO batches, recalls, and controlled register', async () => {
    pharmacyService.listDrugBatches.mockResolvedValue([
      { id: 10, drug_name: 'Paracetamol OTC', batch_number: 'B-FEFO-1', expiry_date: '2027-02-01', remaining_qty: 4, received_qty: 10, status: 'active' },
    ]);
    pharmacyService.listDrugRecalls.mockResolvedValue([
      { id: 5, drug_name: 'Paracetamol OTC', batch_number: 'B-REC', recall_type: 'quarantine', reason: 'Damaged box', status: 'quarantined' },
    ]);
    pharmacyService.listControlledDrugLogs.mockResolvedValue([
      { id: 1, drug_name: 'Morphine', action_type: 'pos_sale', quantity_delta: -2, balance_after: 8, performed_by_name: 'Pharm 1', witnessed_by_name: 'Pharm 2', created_at: '2026-12-28' },
    ]);

    render(<PharmacyBatchesAndRecallsTab drugs={[]} canManageStock={true} />);

    expect(await screen.findByText('B-FEFO-1')).toBeInTheDocument();
    expect(screen.getByText(/Damaged box/i)).toBeInTheDocument();
    expect(screen.getByText(/Morphine/i)).toBeInTheDocument();
  });

  it('StockTransfersAndReorderPanel renders transfers and triggers auto-reorder scan', async () => {
    reqService.listStockTransfers.mockResolvedValue([
      { id: 1, transfer_no: 'TRF-001', from_store_name: 'Main Store', to_store_name: 'Pharmacy Store', status: 'requested', requested_by_name: 'Staff A' },
    ]);
    reqService.listAutoReorderProposals.mockResolvedValue([]);
    reqService.generateAutoReorderProposals.mockResolvedValue({ generated_count: 1 });

    render(<StockTransfersAndReorderPanel />);

    expect(await screen.findByText(/TRF-001: Main Store → Pharmacy Store/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Scan Low Stock/i }));
    await waitFor(() => expect(reqService.generateAutoReorderProposals).toHaveBeenCalledTimes(1));
  });
});
