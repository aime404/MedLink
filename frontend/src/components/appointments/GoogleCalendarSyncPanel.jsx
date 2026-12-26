import React, { useEffect, useState, useCallback } from 'react';
import {
  getGoogleCalendarStatus,
  getGoogleOAuthUrl,
  disconnectGoogleCalendar,
} from '../../services/googleCalendarService';

export default function GoogleCalendarSyncPanel({ canConnect = false }) {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await getGoogleCalendarStatus();
      setStatus(data);
      setError('');
    } catch (err) {
      setError(err?.response?.data?.message || 'Unable to load Google Calendar integration status.');
    }
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const gcalStatus = params.get('gcal_status');
    const gcalReason = params.get('gcal_reason');
    if (gcalStatus === 'connected') {
      setFeedback('Google Calendar connected successfully.');
    } else if (gcalStatus === 'error') {
      setError(`Google Calendar connection failed (${gcalReason || 'oauth_failed'}).`);
    }
    load();
  }, [load]);

  const handleConnect = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await getGoogleOAuthUrl();
      if (res?.authorization_url) {
        window.location.assign(res.authorization_url);
      }
    } catch (err) {
      setError(err?.response?.data?.message || 'Google Calendar OAuth is not configured.');
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async (connId) => {
    setBusy(true);
    setError('');
    try {
      await disconnectGoogleCalendar(connId);
      await load();
    } catch (err) {
      setError(err?.response?.data?.message || 'Failed to disconnect Google Calendar.');
    } finally {
      setBusy(false);
    }
  };

  if (!status && !error) return null;

  const activeConns = (status?.connections || []).filter((c) => c.status === 'connected');

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3.5 text-xs space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="font-semibold text-slate-900">Google Calendar Synchronization</span>
          <span className="ml-2 text-slate-500">
            {status?.oauth_configured
              ? `OAuth Configured (${activeConns.length} active connection${activeConns.length === 1 ? '' : 's'})`
              : 'Live OAuth unconfigured (missing server credentials)'}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {canConnect && status?.oauth_configured && (
            <button
              type="button"
              disabled={busy}
              onClick={handleConnect}
              className="rounded bg-slate-900 px-2.5 py-1 font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              Connect Google Calendar
            </button>
          )}
          {canConnect && activeConns.map((c) => (
            <button
              key={c.id}
              type="button"
              disabled={busy}
              onClick={() => handleDisconnect(c.id)}
              className="rounded border border-rose-300 px-2.5 py-1 font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50"
            >
              Disconnect ({c.google_account_email || c.calendar_id})
            </button>
          ))}
        </div>
      </div>
      {feedback && <div className="text-emerald-700 font-medium">{feedback}</div>}
      {error && <div className="text-rose-700">{error}</div>}
      <p className="text-[11px] text-slate-500">
        MEDLINK remains the authoritative scheduling source. Calendar events omit diagnoses, prescriptions, and clinical PHI.
      </p>
    </div>
  );
}
