# Editori staging deployment

Use one private GitHub repository for source, Vercel for Next.js, and a private Cloudflare R2 bucket for originals, previews and exports. Run the authenticated media API and FFmpeg on one persistent Node.js 24 host. The broker stays on loopback. The staging catalogue, queue, accounts and quotas still use SQLite. Supabase Auth and Postgres are separate migration work before public launch.

## Environment

### Staging without a domain

The protected Vercel app can use its Vercel URL as the single browser origin. Its `/v1` route forwards small API commands to the local renderer through a Cloudflare Quick Tunnel. The renderer accepts only requests with the shared proxy secret. R2 handles uploads, previews and downloads directly. Keep Vercel Authentication enabled for all deployments. Quick Tunnel URLs change when restarted and are intended for testing.

1. Put the staging bucket's Object Read & Write access key and secret in the ignored `.env.staging` file. Use a staging data directory and port separate from local development. Configure both hosted origins to the exact Vercel alias and set a random `EDITORI_PROXY_TOKEN` of at least 32 characters.
2. Run `npm run staging:media` and leave the renderer running. Start `cloudflared tunnel --url http://127.0.0.1:4329 --http-host-header editori-ai.vercel.app` for the staging port and hostname used in this checkout.
3. Set `EDITORI_MEDIA_UPSTREAM` to the tunnel HTTPS origin and `EDITORI_PROXY_TOKEN` to the same secret as the renderer in the Vercel Production environment. Set `NEXT_PUBLIC_EDITORI_API_ORIGIN=https://editori-ai.vercel.app` and deploy. Visit that alias for the workspace cookie and R2 CORS to work.
4. Open the alias and test the upload and export flow below. If the tunnel restarts, update its upstream origin in Vercel and redeploy.

### Staging with a domain

Choose two HTTPS subdomains on the same registrable domain, such as `editor.example.com` and `media.example.com`. The workspace cookie uses `SameSite=Strict`, so use the custom editor domain for staging. Keep the editor and the media hostname access-restricted. The media tunnel must support credentialed requests and allow CORS preflight from the editor. Test both in a browser before inviting users.

| Location | Setting |
| --- | --- |
| Vercel | Import the confirmed GitHub repository. Use the Next.js preset and Node.js 24. |
| Vercel build | Set `NEXT_PUBLIC_EDITORI_API_ORIGIN=https://media.example.com`. This value can be public. Rebuild after changing it. |
| R2 | Create a private bucket. Use credentials restricted to that bucket. Copy the structure from [r2-cors.json](r2-cors.json), replacing the local origins with the exact staging editor origin. Keep `ETag` exposed for direct multipart upload. |
| Media host | Configure `.env.media` using [the example](.env.example). Set `EDITORI_WEB_ORIGIN=https://editor.example.com`, `EDITORI_PUBLIC_API_ORIGIN=https://media.example.com`, the four R2 settings, and `EDITORI_DATA` to a persistent staging directory. Start `npm run media` under the host's process manager. |
| Cloudflare Tunnel | Forward the protected media hostname to `http://127.0.0.1:4319` and preserve the public Host header. Keep staging data separate from the local development catalogue. |

Keep the R2 secret, broker token and tunnel credentials on their respective servers. Git ignores local credentials, catalogues, build products and Vercel bindings. Public deployments need managed auth and recovery, verified ownership and quota migrations, durable backups, and per-client abuse controls.

## Verification

Start with an anonymous API request and confirm it returns 401 after passing the staging access check. Verify that the wrong origin cannot issue a write or pass preflight. In a browser, register a test account, upload a clip larger than one multipart part, wait for its preview, export a video, and download it. Use a second account to check ownership isolation. Restart the media service and confirm that both accounts and their export history persist. Delete the test media through the editor.
