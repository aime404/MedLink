# MEDLINK — Google Calendar Live Configuration Report

**Date:** 2026-12-26  
**Google Cloud Project ID:** `medlink-518901`  
**OAuth Application:** `MEDLINK Calendar Integration` (`Web application`)  
**Database:** `medlink_test` ONLY (production `medlink` was never accessed, queried, or modified)  
**Git History:** Untouched (no commit, push, reset, clean, stash, or rebase performed)

---

## Final Status

**A — LIVE GOOGLE CALENDAR INTEGRATION VERIFIED**

Live Google OAuth authorization, encrypted token persistence, and end-to-end Google Calendar event synchronization (create, duplicate skip, reschedule update, and cancellation delete) have been verified against the live Google Calendar API on `medlink_test`.

---

## 1. Environment & Callback Configuration

- **Backend Origin:** `http://localhost:5001` (`PORT=5001` in `backend/.env`)
- **Frontend Origin:** `http://localhost:5173` (`FRONTEND_ORIGIN=http://localhost:5173` in `backend/.env`, `frontend/vite.config.js` `port: 5173`, `frontend/.env` `VITE_API_BASE_URL=http://127.0.0.1:5001/api`)
- **Exact Callback URL / Authorized Redirect URI:** `http://localhost:5001/api/calendar/google/oauth/callback` (`GET /api/calendar/google/oauth/callback`)
- **Required Scope:** `https://www.googleapis.com/auth/calendar.events`

### Environment Variable Status (`backend/.env`, names only — no values exposed)
| Variable | Status | Notes |
|---|---|---|
| `GOOGLE_CLIENT_ID` | **Configured** | Loaded and verified |
| `GOOGLE_CLIENT_SECRET` | **Configured** | Loaded and verified *(security note: because a secret was pasted into chat during setup, rotate the Client Secret in Google Cloud Console after testing)* |
| `GOOGLE_REDIRECT_URI` | **Configured** | `http://localhost:5001/api/calendar/google/oauth/callback` |
| `JWT_SECRET` | **Configured** | Used for HMAC-SHA256 OAuth `state` signing and fallback AES-256-GCM key derivation |
| `FRONTEND_ORIGIN` | **Configured** | `http://localhost:5173` |

---

## 2. Live OAuth Authorization & Issues Resolved During Activation

1. **Unassigned Admin Scope Compatibility:** Updated `verifyInitiatingUserForOAuthTx` in `backend/src/services/googleCalendar.service.js` so `unassigned`-scoped `admin` accounts (`primary_facility_id = NULL`) are accepted consistently with `reportScope.service.js`.
2. **Same-Tab OAuth Redirect:** Updated `frontend/src/components/appointments/GoogleCalendarSyncPanel.jsx` to initiate OAuth in the same tab (`window.location.assign`) so `sessionStorage` JWT authentication is preserved on redirect back to `/appointments`.
3. **Default Active Facility Resolution:** Updated `googleCalendar.controller.js` (`getAuthUrl`) and `googleCalendar.service.js` (`resolveDefaultFacilityId`) to resolve the first active facility from `facilities` (`id = 535`) instead of assuming `facility_id = 1`.

---

## 3. Live Database & Synchronization Evidence (`medlink_test`)

- **Encrypted Connection Persisted:**
  - `google_calendar_connections` `id = 29` (`user_id = 1`, `facility_id = 535`, `calendar_id = 'primary'`, `oauth_scope = 'https://www.googleapis.com/auth/calendar.events'`, `status = 'connected'`, `connected_at = '2026-12-26 17:06:30'`, `access_token_enc` length `564`, `refresh_token_enc` length `312`).
  - `audit_logs` `id = 94729`: `Connected Google Calendar OAuth integration`.
- **Live Appointment Synchronization Verified:**
  1. **Create:** `sync_status: 'synced'`, `has_google_event_id: true`, `last_error: undefined`
  2. **Duplicate Prevention:** `skipped_unchanged: true`
  3. **Reschedule (`PATCH`):** `sync_status: 'synced'`, `same_event_id: true`
  4. **Cancel (`DELETE`):** `sync_status: 'cancelled'` (temporary test event removed from Google Calendar and temporary test appointment cleaned from `medlink_test`)
- **Automated Tests:** `tests/googleCalendarOAuthCallback.test.js` (`1/1` passed), `tests/module1fGoogleCalendarSync.test.js` (`1/1` passed), `frontend/tests/module1fGoogleCalendarSync.test.mjs` (`1/1` passed), and `vite build` (`16.06s`, passed).
- **Production `medlink`:** **Confirmed untouched.**
