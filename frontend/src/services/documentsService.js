import apiClient from './apiClient';

export async function listPatientDocuments(params = {}) {
  const res = await apiClient.get('/documents', { params });
  return res.data?.data || [];
}

export async function uploadPatientDocument(payload) {
  const res = await apiClient.post('/documents', payload);
  return res.data?.data;
}

export async function fetchDocumentBlob(documentId, { inline = false } = {}) {
  const res = await apiClient.get(`/documents/${documentId}/content`, {
    params: inline ? { inline: 1 } : {},
    responseType: 'blob',
  });
  return res.data;
}
