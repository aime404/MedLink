import React, { useEffect, useState, useCallback } from 'react';
import { getPatientIps, generateIpsDraft, approveIpsVersion, downloadIpsPdf } from '../../services/ipsService';

const STATUS_BADGES = {
  approved: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  needs_re_review: 'bg-amber-100 text-amber-900 border-amber-300',
  draft: 'bg-sky-100 text-sky-800 border-sky-200',
  superseded: 'bg-slate-100 text-slate-600 border-slate-200',
  verified: 'bg-emerald-50 text-emerald-700',
  unreviewed: 'bg-amber-50 text-amber-800',
  not_recorded: 'bg-slate-100 text-slate-600',
};

export function IpsSectionBadges({ availability, verificationStatus }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[11px] font-medium">
      <span className={`rounded px-1.5 py-0.5 ${availability === 'available' ? 'bg-slate-100 text-slate-700' : 'bg-rose-50 text-rose-700'}`}>
        {availability === 'available' ? 'Recorded' : 'Unavailable'}
      </span>
      <span className={`rounded px-1.5 py-0.5 ${STATUS_BADGES[verificationStatus] || 'bg-slate-100 text-slate-600'}`}>
        {String(verificationStatus || 'unrecorded').replace(/_/g, ' ')}
      </span>
    </span>
  );
}

export default function IpsSummaryPanel({ patientId, canManage = false, canApprove = false }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reason, setReason] = useState('');

  const load = useCallback(async () => {
    if (!patientId) return;
    setLoading(true);
    setError('');
    try {
      const res = await getPatientIps(patientId);
      setData(res);
    } catch (err) {
      setError(err?.response?.data?.message || 'Unable to load International Patient Summary.');
    } finally {
      setLoading(false);
    }
  }, [patientId]);

  useEffect(() => {
    load();
  }, [load]);

  const handleGenerate = async () => {
    setBusy(true);
    setError('');
    try {
      await generateIpsDraft(patientId, { amendment_reason: reason || undefined });
      setReason('');
      await load();
    } catch (err) {
      setError(err?.response?.data?.message || 'Failed to generate IPS draft.');
    } finally {
      setBusy(false);
    }
  };

  const handleApprove = async (versionId) => {
    setBusy(true);
    setError('');
    try {
      await approveIpsVersion(versionId, { approval_notes: reason || undefined });
      setReason('');
      await load();
    } catch (err) {
      setError(err?.response?.data?.message || 'Failed to approve IPS version.');
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadPdf = async (versionId) => {
    try {
      const blob = await downloadIpsPdf(versionId);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `IPS-${data?.patient?.patient_no || patientId}-v${versionId}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err?.response?.data?.message || 'Failed to export IPS PDF.');
    }
  };

  if (loading && !data) {
    return <div className="rounded-lg border bg-white p-4 text-sm text-slate-500">Loading International Patient Summary...</div>;
  }

  const activeSummary = data?.latest_approved?.summary || data?.latest_draft?.summary || data?.live_summary;
  const sections = activeSummary?.sections || {};
  const missing = activeSummary?.missing_sections || [];

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
        <div>
          <h3 className="text-base font-semibold text-slate-900">International Patient Summary (IPS)</h3>
          <p className="text-xs text-slate-500">
            Aggregates verified, historical, unreviewed, and unavailable clinical sections without inventing missing data.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {data?.latest_approved && (
            <span className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${STATUS_BADGES[data.latest_approved.effective_status]}`}>
              Approved v{data.latest_approved.version_no}
              {data.latest_approved.needs_re_review ? ' — Re-review required' : ''}
            </span>
          )}
          {(data?.latest_approved || data?.latest_draft) && (
            <button
              type="button"
              onClick={() => handleDownloadPdf((data.latest_approved || data.latest_draft).id)}
              className="rounded border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Export PDF
            </button>
          )}
          {canManage && (
            <button
              type="button"
              disabled={busy}
              onClick={handleGenerate}
              className="rounded bg-indigo-600 px-3 py-1 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              Generate Draft
            </button>
          )}
          {canApprove && data?.latest_draft && (
            <button
              type="button"
              disabled={busy}
              onClick={() => handleApprove(data.latest_draft.id)}
              className="rounded bg-emerald-600 px-3 py-1 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              Approve Draft v{data.latest_draft.version_no}
            </button>
          )}
        </div>
      </div>

      {error && <div className="rounded border border-rose-200 bg-rose-50 p-2 text-xs text-rose-700">{error}</div>}

      {data?.latest_approved?.needs_re_review && (
        <div className="rounded border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900">
          Source clinical records have changed since IPS v{data.latest_approved.version_no} was approved. Generate and approve a new version.
        </div>
      )}

      {canManage && (
        <input
          type="text"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="Optional amendment or clinical review note..."
          className="w-full rounded border border-slate-200 px-3 py-1.5 text-xs text-slate-700"
        />
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
        <div className="rounded border p-3 space-y-1">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-slate-800">Allergies & Intolerances</span>
            <IpsSectionBadges availability={sections.allergies?.availability} verificationStatus={sections.allergies?.verification_status} />
          </div>
          <p className="text-slate-600">{sections.allergies?.summary_text}</p>
        </div>

        <div className="rounded border p-3 space-y-1">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-slate-800">Immunizations</span>
            <IpsSectionBadges availability={sections.immunizations?.availability} verificationStatus={sections.immunizations?.verification_status} />
          </div>
          <p className="text-slate-600">{sections.immunizations?.note}</p>
        </div>

        <div className="rounded border p-3 space-y-1">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-slate-800">Active & Significant Diagnoses</span>
            <IpsSectionBadges availability={sections.diagnoses?.availability} verificationStatus={sections.diagnoses?.verification_status} />
          </div>
          {(sections.diagnoses?.items || []).length === 0 ? (
            <p className="text-slate-400">No diagnoses recorded.</p>
          ) : (
            <ul className="list-disc pl-4 space-y-0.5 text-slate-700">
              {sections.diagnoses.items.slice(0, 6).map((d) => (
                <li key={d.id}>
                  {d.name} {d.icd11_code ? `(${d.icd11_code})` : ''} — {d.clinical_status} / {d.verification_status}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="rounded border p-3 space-y-1">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-slate-800">Medications</span>
            <IpsSectionBadges availability={sections.medications?.availability} verificationStatus={sections.medications?.verification_status} />
          </div>
          {(sections.medications?.items || []).length === 0 ? (
            <p className="text-slate-400">No prescriptions recorded.</p>
          ) : (
            <ul className="list-disc pl-4 space-y-0.5 text-slate-700">
              {sections.medications.items.slice(0, 6).map((m) => (
                <li key={m.id}>
                  {m.drug_name} {m.dose || ''} {m.frequency || ''} — {m.clinical_status} / {m.verification_status}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {missing.length > 0 && (
        <div className="rounded bg-slate-50 p-2.5 text-[11px] text-slate-600">
          <strong>Missing / Unavailable Sections:</strong> {missing.join(', ')} (missing clinical data is never treated as negative).
        </div>
      )}

      {(data?.versions || []).length > 0 && (
        <div className="border-t pt-3">
          <h4 className="text-xs font-semibold text-slate-700 mb-1.5">Version History</h4>
          <div className="space-y-1 text-xs">
            {data.versions.map((v) => (
              <div key={v.id} className="flex flex-wrap items-center justify-between rounded bg-slate-50 px-2.5 py-1.5">
                <span>
                  <strong>v{v.version_no}</strong> ({v.effective_status}) — Author: {v.authored_by_name || v.authored_by}
                  {v.approved_by_name ? ` | Approved by: ${v.approved_by_name}` : ''}
                </span>
                <button type="button" onClick={() => handleDownloadPdf(v.id)} className="text-indigo-600 hover:underline">
                  PDF
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
