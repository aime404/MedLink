import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { hasPermission } from '../../utils/permissions';
import * as docSvc from '../../services/documentsService';

const DOC_TYPES = [
  { value: 'radiology_image', label: 'Radiology Image' },
  { value: 'radiology_report', label: 'Radiology Report' },
  { value: 'xray_image', label: 'X-Ray Image' },
  { value: 'dental_xray', label: 'Dental X-Ray' },
  { value: 'lab_report', label: 'Laboratory Report' },
  { value: 'consent', label: 'Consent Form' },
  { value: 'refusal', label: 'Refusal Form' },
  { value: 'acceptance_letter', label: 'Acceptance Letter' },
  { value: 'referral', label: 'Referral Letter' },
  { value: 'clinical_attachment', label: 'Clinical Attachment' },
  { value: 'other', label: 'Other' },
];

const MAX_BYTES = 5 * 1024 * 1024;

export default function PatientDocumentsPanel({ patientId, visitId = null, serviceOrderId = null, defaultDocType = 'clinical_attachment', heading = 'Patient Documents & Clinical Attachments' }) {
  const { user } = useAuth();
  const canView = hasPermission(user, 'documents.view') || hasPermission(user, 'patients.view') || hasPermission(user, 'diagnostics.view') || hasPermission(user, 'consultations.read');
  const canUpload = hasPermission(user, 'documents.upload') || hasPermission(user, 'patients.update') || hasPermission(user, 'diagnostics.manage') || hasPermission(user, 'consultations.write');

  const [docs, setDocs] = useState([]);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [docType, setDocType] = useState(defaultDocType);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [fileObj, setFileObj] = useState(null);
  const [previewUrl, setPreviewUrl] = useState(null);
  const [previewMime, setPreviewMime] = useState('');

  const loadDocs = useCallback(async () => {
    if (!patientId || !canView) return;
    setLoading(true);
    setError('');
    try {
      const params = { patient_id: patientId };
      if (visitId) params.visit_id = visitId;
      if (serviceOrderId) params.service_order_id = serviceOrderId;
      const rows = await docSvc.listPatientDocuments(params);
      setDocs(rows);
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to load documents.');
    } finally {
      setLoading(false);
    }
  }, [patientId, visitId, serviceOrderId, canView]);

  useEffect(() => {
    loadDocs();
  }, [loadDocs]);

  useEffect(() => () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);

  async function handleUpload(e) {
    e.preventDefault();
    if (!fileObj || !title.trim()) {
      setError('Title and file selection are required.');
      return;
    }
    if (fileObj.size > MAX_BYTES) {
      setError('File exceeds 5 MB maximum size.');
      return;
    }
    setUploading(true);
    setError('');
    try {
      const base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read file'));
        reader.readAsDataURL(fileObj);
      });
      await docSvc.uploadPatientDocument({
        patient_id: patientId,
        visit_id: visitId,
        service_order_id: serviceOrderId,
        doc_type: docType,
        title: title.trim(),
        description: description.trim() || null,
        original_filename: fileObj.name,
        content_base64: base64,
      });
      setTitle('');
      setDescription('');
      setFileObj(null);
      await loadDocs();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Document upload failed.');
    } finally {
      setUploading(false);
    }
  }

  async function handleOpen(doc, inline) {
    setError('');
    try {
      const blob = await docSvc.fetchDocumentBlob(doc.id, { inline });
      const url = URL.createObjectURL(blob);
      if (inline) {
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        setPreviewUrl(url);
        setPreviewMime(doc.mime_type || '');
      } else {
        const a = document.createElement('a');
        a.href = url;
        a.download = doc.original_filename || `document-${doc.id}`;
        a.click();
        URL.revokeObjectURL(url);
      }
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to retrieve document.');
    }
  }

  if (!canView) return null;

  return (
    <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
      <div className="border-b border-slate-200 bg-slate-50 px-5 py-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-900">{heading} ({docs.length})</h2>
        <button type="button" onClick={loadDocs} className="text-xs text-slate-600 hover:text-slate-900">Refresh</button>
      </div>

      <div className="p-5 space-y-4">
        {error && <div className="rounded border border-red-200 bg-red-50 p-2.5 text-xs text-red-700">{error}</div>}

        {canUpload && (
          <form onSubmit={handleUpload} className="grid grid-cols-1 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:grid-cols-5">
            <select value={docType} onChange={(e) => setDocType(e.target.value)} className="rounded border px-2 py-1.5 text-xs bg-white">
              {DOC_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
            </select>
            <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Document title" className="rounded border px-2.5 py-1.5 text-xs bg-white" required />
            <input type="text" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Notes (optional)" className="rounded border px-2.5 py-1.5 text-xs bg-white" />
            <input type="file" accept=".png,.jpg,.jpeg,.webp,.pdf,.dcm" onChange={(e) => setFileObj(e.target.files?.[0] || null)} className="text-xs" required />
            <button type="submit" disabled={uploading} className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50">
              {uploading ? 'Uploading...' : 'Upload Attachment'}
            </button>
          </form>
        )}

        {loading ? (
          <p className="text-xs text-slate-500">Loading documents...</p>
        ) : docs.length === 0 ? (
          <p className="text-xs text-slate-500">No clinical documents attached yet.</p>
        ) : (
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b text-slate-500">
                <th className="py-1.5">Category</th>
                <th className="py-1.5">Title</th>
                <th className="py-1.5">File</th>
                <th className="py-1.5">Uploaded By</th>
                <th className="py-1.5">Actions</th>
              </tr>
            </thead>
            <tbody>
              {docs.map((d) => (
                <tr key={d.id} className="border-b last:border-0">
                  <td className="py-2 font-mono">{d.doc_type}</td>
                  <td className="py-2">{d.title || d.original_filename}</td>
                  <td className="py-2 text-slate-500">{d.mime_type} ({Math.round((d.file_size_bytes || 0) / 1024)} KB)</td>
                  <td className="py-2">{d.uploaded_by_name || '-'}</td>
                  <td className="py-2 flex gap-2">
                    <button type="button" onClick={() => handleOpen(d, true)} className="rounded border px-2 py-0.5 text-[11px] hover:bg-slate-50">Preview</button>
                    <button type="button" onClick={() => handleOpen(d, false)} className="rounded border px-2 py-0.5 text-[11px] hover:bg-slate-50">Download</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {previewUrl && (
          <div className="rounded-lg border border-slate-200 p-3 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold">Document Preview</span>
              <button type="button" onClick={() => { URL.revokeObjectURL(previewUrl); setPreviewUrl(null); }} className="text-rose-600 hover:underline">Close Preview</button>
            </div>
            {previewMime.startsWith('image/') ? (
              <img src={previewUrl} alt="Clinical attachment preview" className="max-h-96 rounded border object-contain" />
            ) : previewMime === 'application/pdf' ? (
              <iframe src={previewUrl} title="PDF Document Preview" className="h-96 w-full rounded border" />
            ) : (
              <p className="text-xs text-slate-600">Binary clinical file ({previewMime}) ready — use Download to open in a dedicated DICOM/clinical viewer.</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
