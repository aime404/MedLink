import React, { useCallback, useEffect, useState } from 'react';
import {
  LiveKitRoom,
  VideoConference,
  RoomAudioRenderer,
  ConnectionStateToast,
} from '@livekit/components-react';
import '@livekit/components-styles';
import { FileText, MessageSquare, PhoneOff, RefreshCw, Send, Upload, Video } from 'lucide-react';

export default function LiveKitTelehealthRoom({
  room,
  role = 'patient',
  onRequestToken,
  onListMessages,
  onSendMessage,
  onListDocuments,
  onUploadDocument,
  onDownloadDocument,
  onEndConsultation = null,
  onLeave,
}) {
  const [tokenData, setTokenData] = useState(null);
  const [connectError, setConnectError] = useState('');
  const [mediaWarning, setMediaWarning] = useState('');
  const [loadingToken, setLoadingToken] = useState(true);

  const [messages, setMessages] = useState([]);
  const [msgText, setMsgText] = useState('');
  const [sendingMsg, setSendingMsg] = useState(false);

  const [documents, setDocuments] = useState([]);
  const [docTitle, setDocTitle] = useState('');
  const [docFile, setDocFile] = useState(null);
  const [uploadingDoc, setUploadingDoc] = useState(false);
  const [sideError, setSideError] = useState('');

  const loadSideData = useCallback(async () => {
    try {
      const [msgs, docs] = await Promise.all([
        onListMessages(room.id).catch(() => []),
        onListDocuments(room.id).catch(() => []),
      ]);
      setMessages(msgs || []);
      setDocuments(docs || []);
    } catch {
      // ignore transient poll failures
    }
  }, [room.id, onListMessages, onListDocuments]);

  const fetchToken = useCallback(async () => {
    setLoadingToken(true);
    setConnectError('');
    try {
      const res = await onRequestToken(room.id);
      setTokenData(res);
    } catch (err) {
      setTokenData(null);
      setConnectError(
        err?.response?.data?.error?.message ||
          'LiveKit telehealth server is currently unavailable or unconfigured.'
      );
    } finally {
      setLoadingToken(false);
    }
  }, [room.id, onRequestToken]);

  useEffect(() => {
    fetchToken();
    loadSideData();
    const timer = setInterval(loadSideData, 5000);
    return () => clearInterval(timer);
  }, [fetchToken, loadSideData]);

  async function handleSendMessage(e) {
    e.preventDefault();
    if (!msgText.trim()) return;
    setSendingMsg(true);
    setSideError('');
    try {
      const clientMsgId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      await onSendMessage(room.id, { message_text: msgText.trim(), client_message_id: clientMsgId });
      setMsgText('');
      await loadSideData();
    } catch (err) {
      setSideError(err?.response?.data?.error?.message || 'Failed to send message.');
    } finally {
      setSendingMsg(false);
    }
  }

  async function handleUploadDoc(e) {
    e.preventDefault();
    if (!docFile || !docTitle.trim()) return;
    setUploadingDoc(true);
    setSideError('');
    try {
      const base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read selected file.'));
        reader.readAsDataURL(docFile);
      });
      await onUploadDocument(room.id, {
        title: docTitle.trim(),
        original_filename: docFile.name,
        content_base64: base64,
        doc_type: 'clinical_attachment',
      });
      setDocTitle('');
      setDocFile(null);
      await loadSideData();
    } catch (err) {
      setSideError(err?.response?.data?.error?.message || err?.message || 'Failed to share document.');
    } finally {
      setUploadingDoc(false);
    }
  }

  async function handleDownload(doc) {
    try {
      setSideError('');
      const blob = await onDownloadDocument(room.id, doc.document_id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = doc.original_filename || `document-${doc.document_id}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setSideError(err?.response?.data?.error?.message || 'Failed to download shared document.');
    }
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Video className="w-4 h-4 text-blue-600" />
            Telehealth Room {room.room_code} · {room.appointment_no}
          </div>
          <div className="text-xs text-slate-500">
            {role === 'doctor' ? `Patient: ${room.patient_name}` : `Clinician: ${room.doctor_name}`} · Status: <strong>{room.status}</strong> · No automatic recording
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={fetchToken}
            className="inline-flex items-center gap-1 rounded border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Reconnect
          </button>
          {role === 'doctor' && onEndConsultation && room.status !== 'completed' && (
            <button
              type="button"
              onClick={() => onEndConsultation(room.id)}
              className="inline-flex items-center gap-1 rounded bg-rose-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-rose-700"
            >
              <PhoneOff className="w-3.5 h-3.5" /> End Consultation
            </button>
          )}
          <button
            type="button"
            onClick={onLeave}
            className="rounded border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Leave Room
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 space-y-2">
          {mediaWarning && (
            <div className="rounded border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-800">
              {mediaWarning}
            </div>
          )}
          {loadingToken ? (
            <div className="flex h-64 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-500">
              Requesting secure LiveKit room authorization...
            </div>
          ) : connectError || !tokenData?.token || !tokenData?.livekit_url ? (
            <div className="flex h-64 flex-col items-center justify-center rounded-lg border border-amber-200 bg-amber-50/70 p-4 text-center space-y-2">
              <div className="text-xs font-semibold text-amber-900">Live Video/Audio Unavailable</div>
              <div className="text-xs text-amber-800 max-w-md">
                {connectError || 'LiveKit server credentials are not configured on this server.'}
              </div>
              <div className="text-[11px] text-amber-700">
                Persistent consultation chat and secure document sharing remain available on the right.
              </div>
            </div>
          ) : (
            <div className="overflow-hidden rounded-lg border border-slate-200 bg-slate-950 min-h-[340px]">
              <LiveKitRoom
                serverUrl={tokenData.livekit_url}
                token={tokenData.token}
                connect={true}
                audio={true}
                video={true}
                options={{ adaptiveStream: true, dynacast: true }}
                onMediaDeviceFailure={(failure) =>
                  setMediaWarning(
                    `Camera/microphone permission or device error (${failure || 'check browser permissions'}). You can still use chat and document exchange.`
                  )
                }
                onError={(err) => setConnectError(err?.message || 'LiveKit connection error.')}
                data-lk-theme="default"
              >
                <ConnectionStateToast />
                <VideoConference />
                <RoomAudioRenderer />
              </LiveKitRoom>
            </div>
          )}
        </div>

        <div className="space-y-4">
          {sideError && (
            <div className="rounded border border-rose-200 bg-rose-50 p-2 text-xs text-rose-700">{sideError}</div>
          )}

          {/* Persistent Consultation Chat */}
          <div className="rounded-lg border border-slate-200 p-3 space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
              <MessageSquare className="w-3.5 h-3.5 text-blue-600" /> Consultation Chat
            </div>
            <div className="max-h-44 overflow-y-auto space-y-1.5 rounded bg-slate-50 p-2 text-xs">
              {messages.map((m) => (
                <div key={m.id} className="rounded bg-white p-1.5 border border-slate-100">
                  <div className="flex justify-between text-[10px] text-slate-400">
                    <span className="font-semibold text-slate-700">{m.sender_name} ({m.sender_role})</span>
                    <span>{String(m.created_at || '').slice(11, 16)}</span>
                  </div>
                  <div className="text-slate-800 mt-0.5">{m.message_text}</div>
                </div>
              ))}
              {messages.length === 0 && <div className="text-slate-400 text-center py-2">No messages yet.</div>}
            </div>
            <form onSubmit={handleSendMessage} className="flex gap-1.5">
              <input
                type="text"
                placeholder="Type secure message..."
                value={msgText}
                onChange={(e) => setMsgText(e.target.value)}
                className="flex-1 rounded border border-slate-300 px-2 py-1 text-xs"
              />
              <button
                type="submit"
                disabled={sendingMsg || !msgText.trim()}
                className="inline-flex items-center gap-1 rounded bg-blue-600 px-2.5 py-1 text-xs font-medium text-white disabled:opacity-50"
              >
                <Send className="w-3 h-3" />
              </button>
            </form>
          </div>

          {/* Secure Document & Image Exchange */}
          <div className="rounded-lg border border-slate-200 p-3 space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
              <FileText className="w-3.5 h-3.5 text-indigo-600" /> Shared Documents &amp; Images
            </div>
            <form onSubmit={handleUploadDoc} className="space-y-1.5">
              <input
                type="text"
                required
                placeholder="Document title (e.g. Lab Report)"
                value={docTitle}
                onChange={(e) => setDocTitle(e.target.value)}
                className="w-full rounded border border-slate-300 px-2 py-1 text-xs"
              />
              <div className="flex items-center gap-1.5">
                <input
                  type="file"
                  accept=".png,.jpg,.jpeg,.webp,.pdf"
                  onChange={(e) => setDocFile(e.target.files?.[0] || null)}
                  className="flex-1 text-[11px]"
                />
                <button
                  type="submit"
                  disabled={uploadingDoc || !docFile || !docTitle.trim()}
                  className="inline-flex items-center gap-1 rounded bg-indigo-600 px-2 py-1 text-xs font-medium text-white disabled:opacity-50"
                >
                  <Upload className="w-3 h-3" /> Share
                </button>
              </div>
            </form>
            <div className="max-h-36 overflow-y-auto space-y-1 text-xs">
              {documents.map((d) => (
                <div key={d.document_id} className="flex items-center justify-between rounded bg-slate-50 p-1.5">
                  <div className="truncate pr-2">
                    <div className="font-medium text-slate-800 truncate">{d.title}</div>
                    <div className="text-[10px] text-slate-400">By {d.shared_by_name} ({d.shared_by_role})</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDownload(d)}
                    className="text-blue-600 hover:underline text-[11px] shrink-0"
                  >
                    Download
                  </button>
                </div>
              ))}
              {documents.length === 0 && <div className="text-slate-400 text-center py-1">No shared documents yet.</div>}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
