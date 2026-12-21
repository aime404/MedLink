import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  getWorkflowStageBadgeProps,
  validateDiagnosticAmendmentForm,
} from '../src/utils/diagnosticsHelpers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

describe('Stage 9 — Diagnostics Exam Completion & Post-Release Amendment Helpers', () => {
  it('maps exam_completed workflow stage badge cleanly', () => {
    const badge = getWorkflowStageBadgeProps('exam_completed');
    assert.equal(badge.label, 'Exam Completed');
    assert.equal(badge.tone, 'blue');
  });

  it('validates post-release diagnostic report amendment inputs strictly', () => {
    assert.equal(
      validateDiagnosticAmendmentForm({ amendment_reason: 'fix', result_text: 'Updated finding' }).valid,
      false,
      'Reason shorter than 5 characters must fail'
    );
    assert.equal(
      validateDiagnosticAmendmentForm({ amendment_reason: 'Analyzer dilution factor corrected', result_text: '', numeric_value: '' }).valid,
      false,
      'Empty findings and empty numeric value must fail'
    );
    assert.equal(
      validateDiagnosticAmendmentForm({ amendment_reason: 'Analyzer dilution factor corrected', result_text: '', numeric_value: 'not-a-num' }).valid,
      false,
      'Non-numeric value must fail'
    );
    const ok = validateDiagnosticAmendmentForm({
      amendment_reason: '  Senior radiologist addendum for subtle pleural effusion  ',
      result_text: 'Small right basal pleural effusion noted on lateral view.',
    });
    assert.equal(ok.valid, true);
    assert.equal(ok.reason, 'Senior radiologist addendum for subtle pleural effusion');
  });
});

describe('Stage 9B — Inpatient Transfer Payload, MAR Missed Status & Emergency Follow-Up UI', () => {
  it('AdmissionsPage handleTransfer forwards zero_charge_reason and MAR dropdown includes missed status', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../src/pages/AdmissionsPage.jsx'), 'utf8');
    assert.match(src, /opsService\.transferBed\(selected\.admission\.id,\s*\{[\s\S]*to_bed_id:\s*Number\(transferForm\.to_bed_id\)[\s\S]*transfer_reason:\s*transferForm\.transfer_reason[\s\S]*zero_charge_reason:/);
    assert.match(src, /<option value="missed">/);
    assert.match(src, /<option value="held">/);
    assert.match(src, /<option value="refused">/);
    assert.match(src, /<option value="administered">/);
  });

  it('FinanceAccountingPage computes total_outstanding_amount and gates Mark Follow-Up by billing.manage / finance.approve', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../src/pages/FinanceAccountingPage.jsx'), 'utf8');
    assert.match(src, /canResolveEmergencyFollowup\s*=\s*hasAnyPermission\(user,\s*\[\s*'billing\.manage'\s*,\s*'finance\.approve'\s*\]\)/);
    assert.match(src, /ef\.total_outstanding_amount\s*!==\s*undefined/);
    assert.match(src, /!\[['"]reconciled['"],\s*['"]settled['"],\s*['"]waived['"]\]\.includes\(ef\.followup_status\)/);
    assert.match(src, /\{canResolveEmergencyFollowup\s*&&\s*\(/);
  });
});
