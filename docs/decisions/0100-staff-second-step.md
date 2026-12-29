# 0100. Staff second step and console access controls

- **Date:** 2026-12-26
- **Status:** Accepted

## Context
Staff accounts (`admin` and `moderator`) are stored in the same `users` and `local_users` tables as regular app accounts
and share the 90-day session model used by the mobile app. Opening the admin console grants access to customer records,
AI provider keys and system settings, so console access needs stronger boundaries than an ordinary app session.

## Decision
1. **Authenticator app second step (`staff_second_steps`, `api/lib/staff-totp.ts`, `api/staff-access-router.ts`).** Every
   staff account enrolls an RFC 6238 TOTP authenticator app and receives eight one-time recovery codes (stored only as
   HMAC-SHA256 hashes). TOTP secrets are sealed with `sealProviderKey` and each verified 30-second step is recorded in
   `last_step` so a code can only be used once.
2. **Short console window on the session (`sessions.staff_until`).** Passing the second step stamps `staff_until` on the
   current session for `STAFF_SESSION_HOURS` (8 hours by default, 1–24 hours) and invalidates the session cache.
   `adminProcedure` and `moderatorProcedure` require an active `staff_until` timestamp; without it, a staff account can
   still use the phone app as a normal user, while every console procedure answers `FORBIDDEN`.
3. **Optional network allowlist (`ADMIN_ALLOWED_IPS`).** When configured as a comma-separated list of IP addresses or
   CIDR ranges (e.g. a private tunnel or office addresses), both `/admin` routes in `api/boot.ts` and all staff tRPC
   procedures (`staffDoorProcedure`, `moderatorProcedure`, `adminProcedure`) refuse requests from outside the list.
4. **At least one admin always remains (`assertOtherAdminRemains`).** Demoting or deleting an admin account across
   `users` and `local_users` is refused when no other admin exists, and admins cannot delete their own account from the
   console.
5. **Read auditing.** Opening a person's page (`adminConsole.person`, `adminConsole.personUsage`), listing customer
   sentences (`adminConsole.classifications`) and searching accounts (`adminConsole.searchPeople`, without logging the
   query text) write entries to `admin_audit_logs`.

## Consequences
- Staff sign in with Google or phone+password as usual, then complete the authenticator step once every
  `STAFF_SESSION_HOURS` before any console screen loads.
- Another verified admin can reset a lost authenticator device via `staffAccess.resetForStaff`, which clears
  `staff_second_steps` and revokes `staff_until` on that staff member's sessions.
- Account deletion (`purgeUserData`) removes `staff_second_steps` along with `sessions`.
