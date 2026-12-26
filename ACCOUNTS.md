# Accounts and workspace ownership

Open the editor and choose **Create account**. Usernames are case-insensitive, 3–32 characters and allow letters, numbers, underscores and hyphens. Passwords must be 12–256 characters. The header account menu shows usage and signs out. The draft is saved to the media service after a short delay and again on sign-out. Concurrent edits to the same draft use the last saved version.

Each account owns one personal workspace. The service checks ownership for uploads, resumable parts, media, thumbnails, previews, draft references, job creation, status, cancellation, download and deletion. Worker credentials are separate. The broker issues workers access only to the sources in the current job. Already issued signed object links remain usable until they expire.

## Existing library

Media created before the account migration is private and unassigned. The first signup does not inherit it. No credentials have been generated for you. To transfer all unassigned media and exports on this installation, create your account first. Back up the data directory while the media service is stopped, then run `npm run claim:legacy -- your_username` from this checkout with the same storage configuration. It targets only records without an owner and never changes existing assignments. Restart the editor. Older browser-only timeline data is left untouched and is not automatically imported. Previously completed exports are not charged retrospectively. An imported library that exceeds its storage limit can still be downloaded or reduced.

## Quotas

| Setting in .env.media | Default | Accounting |
| --- | ---: | --- |
| CUTROOM_STORAGE_BYTES | 500000000 | Original file sizes, including reservations during transfer. Remove an asset to reclaim space. |
| CUTROOM_VIDEO_LIMIT | 3 | Monthly MP4 exports |
| CUTROOM_FRAME_LIMIT | 30 | Monthly PNG exports |
| CUTROOM_ACTIVE_LIMIT | 1 | Accepted exports waiting or rendering per account |
| CUTROOM_UPLOAD_LIMIT | 2 | Incomplete uploads per account |

Values must be positive integers. Restart the service to apply changes. Storage counts original files only. Plan additional disk or R2 space for proxies, thumbnails, working files and exports. A full upload session expires after 24 hours if incomplete. Job admission reserves a unit for the UTC calendar month of submission. Completing it settles the unit. Failure or cancellation releases it. Duplicate submissions with the same job ID do not double-charge. Deleting a completed export does not refund that unit. Both video resolutions remain available. These are configurable pilot limits, with no payments or automatic upgrades.

## Operational scope

Accounts, salted scrypt verifiers, hashed session identifiers, drafts and usage are stored in the local SQLite catalogue, separately for disk and R2. The HttpOnly, SameSite=Strict cookie lasts seven days. Sign-out invalidates the session on the server. Browser sessions are shared by tabs on the same hostname. The API checks a workspace header on editor requests to avoid applying a stale tab's commands to a new account. Sign-in and registration are throttled together on this loopback installation. Use the same hostname for the editor and media service.

This is an installation-local account system. Anyone with direct access to the SQLite database or media files is trusted. Keep the app on loopback. Internet deployment needs HTTPS and Secure cookies, managed verification and recovery, per-client throttling, account lifecycle controls and an operational database backup policy. Changing storage modes opens a separate account catalogue. R2 object storage does not replace its database.

Run `npm run test:accounts` for ownership and quota tests, `npm run test:queue` for failures and retries, and `npm run test:pipeline` for the authenticated media regression suite. Legacy throughput scripts sign into a temporary account with increased export allowances to test concurrency independently of pilot quotas.
