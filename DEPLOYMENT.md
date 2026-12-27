# Editori staging deployment

Use one private GitHub repository for source, Vercel for Next.js, and a private Cloudflare R2 bucket for originals, previews and exports. Run the authenticated media API and FFmpeg on one persistent Node.js 24 host. The broker stays on loopback. Hosted sign-in uses Clerk once the [hosted cutover](ACCOUNTS.md#switch-the-hosted-deployment-to-clerk) is complete. The staging catalogue can use Supabase Postgres.

## Environment

### Hosted Clerk deployment

Use the editor domain configured for the Clerk production instance. Complete the account and database steps in [Accounts](ACCOUNTS.md#switch-the-hosted-deployment-to-clerk) before switching the hosted deployment. Keep the renderer on loopback and expose it through an HTTPS tunnel.

| Location | Setting |
| --- | --- |
| Vercel | Set NEXT_PUBLIC_EDITORI_API_ORIGIN to the exact editor origin, EDITORI_MEDIA_UPSTREAM to the tunnel HTTPS origin, and EDITORI_PROXY_TOKEN to the renderer's proxy secret. The browser sends API requests to the editor's /v1 route. |
| Clerk keys | Set the production NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY and CLERK_SECRET_KEY on Vercel, and the same CLERK_SECRET_KEY on the renderer. |
| Media host | Set EDITORI_WEB_ORIGIN and EDITORI_PUBLIC_API_ORIGIN to the editor origin, along with the same EDITORI_PROXY_TOKEN, the four R2 settings, and a persistent EDITORI_DATA directory. |
| Cloudflare Tunnel | Forward to the loopback renderer and set the HTTP Host header to the editor hostname. If using a Quick Tunnel, update EDITORI_MEDIA_UPSTREAM whenever the tunnel address changes. |
| R2 | Set the exact editor origin in the bucket CORS policy using [r2-cors.json](r2-cors.json) as a starting point. Keep ETag exposed for direct multipart upload. |

## Verification

Start with an anonymous API request and confirm it returns 401 after passing the staging access check. Verify that the wrong origin cannot issue a write or pass preflight. In a browser, register a test account, upload a clip larger than one multipart part, wait for its preview, export a video, and download it. Use a second account to check ownership isolation. Restart the media service and confirm that both accounts and their export history persist. Delete the test media through the editor.
