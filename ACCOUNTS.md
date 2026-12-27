# Accounts and workspace ownership

Open the editor and choose **Create account**. Clerk handles hosted sign-in. Local development without Clerk uses case-insensitive usernames of 3–32 letters, digits, underscores or hyphens. The header account menu shows usage and signs out. The draft is saved to the media service after a short delay and again on sign-out. Concurrent edits to the same draft use the last saved version.

Each account owns one personal workspace and any number of named photo or video projects. The service checks ownership for uploads, resumable parts, media, thumbnails, previews, project media, draft references, job creation, status, cancellation, download and deletion. Media referenced by a saved project cannot be deleted until those projects no longer use it. Worker credentials are separate. The broker issues workers access only to the sources in the current job. Already issued signed object links remain usable until they expire.

## Clerk sign-in for local development

1. Select **Editori → Development → API keys** in the [Clerk Dashboard](https://dashboard.clerk.com/).
2. In the repository's ignored `.env.local` file, set `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` to the development publishable key and `CLERK_SECRET_KEY` to the development secret key.
3. In the repository's ignored `.env.media` file, set `EDITORI_AUTH_PROVIDER=clerk` and the same `CLERK_SECRET_KEY`.
4. Restart with `npm run dev` and use the Clerk **Sign in** or **Sign up** screen.

Editori stores projects, media, onboarding answers, and usage under its own workspace ID. To link an existing local workspace, verify the owner and use Clerk's Backend API to set the user's **External ID** to the existing local workspace ID in SQLite. The first Clerk sign-in associates that identity with the workspace.

## Existing library

Media created before the account migration is private and unassigned. The first signup does not inherit it. No credentials have been generated for you. To transfer all unassigned media and exports on this installation, create your account first. Back up the data directory while the media service is stopped, then run `npm run claim:legacy -- your_username` from this checkout with the same storage configuration. It targets only records without an owner and never changes existing assignments. Restart the editor. Older browser-only timeline data is left untouched and is not automatically imported. Previously completed exports are not charged retrospectively. An imported library that exceeds its storage limit can still be downloaded or reduced.

## Quotas

| Setting in .env.media | Default | Accounting |
| --- | ---: | --- |
| EDITORI_STORAGE_BYTES | 500000000 | Original file sizes, including reservations during transfer. Remove an asset to reclaim space. |
| EDITORI_VIDEO_LIMIT | 3 | Monthly MP4 exports |
| EDITORI_FRAME_LIMIT | 30 | Monthly PNG exports |
| EDITORI_ACTIVE_LIMIT | 1 | Accepted exports waiting or rendering per account |
| EDITORI_UPLOAD_LIMIT | 2 | Incomplete uploads per account |

Values must be positive integers. Restart the service to apply changes. Storage counts original files only. Plan additional disk or R2 space for proxies, thumbnails, working files and exports. A full upload session expires after 24 hours if incomplete. Job admission reserves a unit for the UTC calendar month of submission. Completing it settles the unit. Failure or cancellation releases it. Duplicate submissions with the same job ID do not double-charge. Deleting a completed export does not refund that unit. Both video resolutions remain available. These are configurable pilot limits, with no payments or automatic upgrades.

## Staging catalogue

The managed renderer reads `.env.staging` and the server-only settings in `.env.supabase.runtime` through `npm run staging:media`. Use the Supabase session-mode Postgres connection with certificate verification and the restricted runtime role. Keep one coordinator per database.

### Switch the hosted deployment to Clerk

1. Configure the Editori Clerk production instance on the site's verified domain. Set the Clerk production publishable and secret keys on Vercel and the same secret key on the renderer. Set `NEXT_PUBLIC_EDITORI_API_ORIGIN`, `EDITORI_MEDIA_UPSTREAM`, and `EDITORI_PROXY_TOKEN` on Vercel. The repository's Vercel configuration skips deployment until these settings are present.
2. Apply the `editori_clerk_identity` database migration. Link existing users in Clerk by setting each verified owner's **External ID** to their current `editori_runtime.accounts.id` through the Clerk Backend API. The first sign-in keeps the original workspace and project ownership. Users sign in again through Clerk.
3. Align the editor and media origins and R2 CORS with the hosted domain. Restart the renderer and deploy the frontend together. Verify an existing account can reopen a saved project and signed-out requests get 401.

[Clerk production setup](https://clerk.com/docs/guides/development/deployment/production)

The staging migration copies account records and drafts, media and export metadata, and the usage ledger. Existing media objects retain their R2 keys. Previous SQLite login sessions and password verifiers stay in the backup. Imported usernames have no verified email mapping and remain archived until an operator verifies ownership.

## Local catalogue

Accounts, salted scrypt verifiers, hashed session identifiers, drafts and usage are stored in the local SQLite catalogue, separately for disk and R2. The HttpOnly, SameSite=Strict cookie lasts seven days. Sign-out invalidates the session on the server. Browser sessions are shared by tabs on the same hostname. The API checks a workspace header on editor requests to avoid applying a stale tab's commands to a new account. Sign-in and registration are throttled together on this loopback installation. Use the same hostname for the editor and media service.

This is an installation-local account system. Anyone with direct access to the SQLite database or media files is trusted. Keep the app on loopback. Internet deployment needs HTTPS and Secure cookies, managed verification and recovery, per-client throttling, account lifecycle controls and an operational database backup policy. Changing storage modes opens a separate account catalogue. R2 object storage does not replace its database.

Run `npm run test:accounts` for ownership and quota tests, `npm run test:queue` for failures and retries, and `npm run test:pipeline` for the authenticated media regression suite. Legacy throughput scripts sign into a temporary account with increased export allowances to test concurrency independently of pilot quotas.
