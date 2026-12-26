# MEDLINK — Google Calendar OAuth Callback Compatibility Fix Report

**Date:** 2026-12-26  
**Database:** `medlink_test` ONLY (production `medlink` was never accessed, queried, or modified)  
**Pre-Fix Backup:** `database/backups/medlink_test_pre_gcal_oauth_fix_20261226.sql` (`3.7M`, SHA-256 `10795c1af282fd88beb4e4f02de3db2e5775149e21bb74c1cca194932aef7021`)  
**Migration Applied:** `056_google_oauth_state_nonces.sql` (SHA-256 `c1fe0bb04c94478d0be86291251fbf621b6e13e90ef9a875574ba7eed046e452`, recorded in `schema_migrations` version `056`)  
**Git History:** Untouched (no commit, push, reset, clean, stash, or rebase performed).

---

## 1. Exact Authorized Redirect URI for Google Cloud Console

- **Local Development Authorized Redirect URI:**
  `http://localhost:5001/api/calendar/google/oauth/callback`
- **Callback Path:** `/api/calendar/google/oauth/callback`
- **Method:** `GET` (browser OAuth redirect from Google, plus backward-compatible authenticated `POST` endpoint preserved)
- **Ready for Google Cloud Configuration:** **Yes.** Configure `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REDIRECT_URI=http://localhost:5001/api/calendar/google/oauth/callback` in `backend/.env` when connecting a Google Cloud OAuth client.

---

## 2. Implemented Changes

- **`database/migrations/056_google_oauth_state_nonces.sql`:**
  - Created `google_oauth_consumed_nonces` (`nonce_hash CHAR(64) PRIMARY KEY`, `user_id`, `facility_id`, `expires_at`, `consumed_at`) for atomic one-time-use OAuth state replay protection.
- **`backend/src/services/googleCalendar.service.js`:**
  - Hardened `verifyOAuthState` so signature length mismatches cleanly throw `INVALID_OAUTH_STATE` rather than a `RangeError`.
  - Added `verifyInitiatingUserForOAuthTx` inside a transaction to confirm the initiating user from validated OAuth state still exists, is active (`is_active = 1`, `account_status = 'active'`), retains `calendar.google.connect` permission (without active `user_permission_denies`), and is authorized for the target `facilityId`.
  - Added `consumeOAuthNonceTx` to hash and persist the state `nonce` in `google_oauth_consumed_nonces`, rejecting replays with `400 REPLAYED_OAUTH_STATE`.
  - Preserved AES-256-GCM encryption (`encryptToken` / `decryptToken`), `GOOGLE_REDIRECT_URI` pass-through on token exchange, and zero token/secret exposure.
- **`backend/src/routes/googleCalendar.routes.js` & `backend/src/controllers/googleCalendar.controller.js`:**
  - Added browser-compatible `GET /api/calendar/google/oauth/callback` (`ctrl.oauthBrowserCallback`) handling Google `error` denials, missing `code`/`state`, and `handleOAuthCallback` errors with safe redirects to `${FRONTEND_ORIGIN}/appointments?gcal_status=...` without leaking authorization codes, tokens, or secrets.
  - Preserved authenticated `POST /api/calendar/google/oauth/callback` (`authenticateUser` + `calendar.google.connect`) and all other Google Calendar API routes.

---

## 3. Verification Results

| Check | Result |
|---|---|
| `backend/tests/googleCalendarOAuthCallback.test.js` (9 scenarios) | **1/1 passed** |
| `backend/tests/module1fGoogleCalendarSync.test.js` | **1/1 passed** |
| Full Sequential Backend Suite (`cd backend && node --test --test-concurrency=1 --test-force-exit tests/*.test.js`) | **165/165 passed** across **25 suites** |
| Full Frontend Test Suite (`node --test frontend/tests/*.test.mjs`) | **60/60 passed** across **16 suites** |
| Frontend Production Build (`cd frontend && npm run build`) | **Passed** (`vite build`, `16.17s`) |
| `medlink_test` Database & Trial Balance Integrity | `active_db = medlink_test`, `gcal_conns = 0`, `unbalanced_jes = 0`, `tb_debit = 391100.00`, `tb_credit = 391100.00`, `tb_diff = 0.00` |
| Production `medlink` Isolation | **Confirmed untouched** |
