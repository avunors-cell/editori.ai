# Editori

Local media editor with password-protected personal workspaces. The [architecture plan](ARCHITECTURE.md) describes the longer-term service. This milestone covers upload, preview, simple timeline edits and native media rendering.

## Open the editor

Use Node.js 24 or later with npm and FFmpeg plus FFprobe on PATH. The FFmpeg build needs libx264, AAC, PNG, JPEG and WebP support. Install dependencies with `npm ci` on a fresh checkout. Then run `npm run dev` and open [Editori](http://127.0.0.1:3000). One command starts both services. Stop a foreground session with Ctrl+C.

The web app listens on 127.0.0.1:3000. The Hono media service listens on 127.0.0.1:4319. Keep one media process per data directory. The media service reads its configuration at startup. Restart it after server code or environment changes.

If port 3000 is busy, set `PORT` in the shell before launching both services so the media API accepts the correct browser origin. In PowerShell, run `$env:PORT = "3001"` then `npm run dev` and open [port 3001](http://127.0.0.1:3001). Drafts are local to each browser origin. If using R2, update the bucket CORS origins to match.

## Accounts and usage

Choose **Create account** at first launch. A username and password identify one private workspace on this installation. After sign-in, the dashboard offers **Edit video** and **Edit photo**. Name the project, upload media and describe the first edit. Each named project keeps its own media, edit state and AI chat. An older single timeline is migrated once into a video project. Use the account button to view quota use or sign out. Limits are adjustable in `.env.media`. See [account setup and migration](ACCOUNTS.md) for access to older media, pilot limits and the [full-minute benchmark](WORKSPACE-BENCHMARK.md).

## Edit with AI

The video workspace keeps the AI chat on the left. Describe a cut there, or start from the dashboard prompt. Add a clip, then describe a cut. For example, try “Keep the first three seconds, mute the audio and fill a vertical 720p frame.” Use **Preview edit** to review the proposed timeline. **Apply edit** saves it through the usual draft flow. **Undo** restores the previous timeline until another change, a reload or removal of a required source. Export remains a separate step.

The AI editor can trim, split, duplicate, remove and reorder clips, change framing, mute audio and set the aspect ratio and resolution. For a text-only edit, the configured provider receives the prompt, numbered clip settings, source durations, media types, audio availability, selection and playhead. The server excludes filenames, existing caption text and workspace identifiers.

- **Analyze video & audio** sends a low-resolution copy of the current timeline with unmuted audio. Try “Keep the scene where the train leaves” or “Cut the silence before the first speaker.” Check the suggested cuts, especially for fast action or overlapping speech.
- **Auto captions** sends unmuted audio for transcription. Leave the prompt empty to preserve the timeline. Select both options to analyze the footage and caption the proposed cut in one request. Generating captions replaces previous captions on application.
- Select a caption time to seek, edit its text or use the remove button. After applying, select a clip to correct its captions in the inspector. Captions follow the source through splits, trims and reordering, and are burned into MP4 and PNG exports. Workers need FFmpeg with the libass filter and fonts for the languages in use.

Share only media you have permission to send. Review [OpenRouter's privacy policy](https://openrouter.ai/privacy) or [Google's data-use terms](https://aistudio.google.com/docs/terms) for the provider you use. Analysis uses a temporary render of the current edit and excludes muted audio. The server limits each analysis to 512 MiB of downloaded proxies and a 10 MiB compressed preview.

Choose the provider in the media server environment. Keep the keys in its secret store or its ignored `.env.media` or `.env.staging` file.

| Environment | Provider settings |
| --- | --- |
| Production | Set `EDITORI_AI_PROVIDER=openrouter` and `OPENROUTER_API_KEY`. OpenRouter is the default. |
| Google AI Studio testing | `npm run dev` defaults to Google AI Studio. Set `GEMINI_API_KEY` from [Google AI Studio](https://aistudio.google.com/apikey), or set `EDITORI_AI_PROVIDER=google` in another environment to use it there. |

OpenRouter defaults to `google/gemini-3.1-flash-lite` for timeline edits, video analysis and captions, and `google/gemini-3.1-flash-lite-image` for photo retouching. `EDITORI_OPENROUTER_TEXT_MODEL` and `EDITORI_OPENROUTER_IMAGE_MODEL` override those models. A replacement text model needs structured output and video and audio inputs. A replacement image model needs reference-image editing. Each request goes through the configured provider.

For a managed Postgres catalogue, apply the OpenRouter consent migration before switching providers. Editori records consent for each provider separately. OpenRouter requests send media to OpenRouter and its selected model provider after the user grants permission. Photo retouching allows one active request per workspace, two active requests per media coordinator, three requests per workspace per minute and 12 total per minute. Local photo crops work without an API key.

Restart the media service after configuration. Run `npm run test:ai` for offline provider tests and `npm run test:projects -- --openrouter` for the OpenRouter project flow with simulated responses. `npm run check:openrouter`, `npm run check:gemini` and `npm run check:gemini:staging` each send one live text request and use that provider's quota. The authenticated `POST /v1/ai/edit` endpoint proposes edits. Each coordinator allows one pending request per workspace, five per workspace per minute and 30 total per minute. These counters reset on restart.

## Pipeline tests and benchmarks

Run `npm run test:pipeline` to exercise the uploader, media service and native renderer with generated files in an isolated temporary library. Run `npm run benchmark` to time six verified exports and replace `benchmark-results.json`. See the [single-job report](BENCHMARK.md) and [concurrent rendering measurements](CAPACITY.md).

### Distributed rendering

The local media API owns a persistent SQLite queue. A supervisor starts independent Node and FFmpeg processes on demand and releases them after idle time. The editor starts with two simultaneous slots and a limit of 1,000 unfinished exports. Set `EDITORI_CONCURRENCY=4` to match the benchmark on a machine with enough disk and memory. Imports share the slot budget. Use one coordinator per catalogue.

See the [distributed worker guide](DISTRIBUTED.md) and [1,000-request results](LOAD-TEST.md). `npm run test:queue` checks claim expiry, duplicate requests, late completions, overload and retries. `npm run benchmark:1000 -- --smoke` runs 12 actual exports. `npm run benchmark:1000` runs 1,000 and replaces `distributed-results.json`. Allow several minutes and at least 1 GB of free temporary space. The four-load benchmark below pins a four-job admission limit to reproduce the earlier overload case.

Use `npm run benchmark:concurrent` for disk or `npm run benchmark:r2` for Miniflare. Both send simultaneous batches at one, two and four workers, then six requests at two workers. Append `-- --minute` for a single four-worker batch of 60-second exports. Each run replaces its own JSON results. Keep plenty of temporary disk space for sources, working files and downloads.

## Use it

1. Drop files into the editor, choose **Import media** or use **Try sample** for the built-in Afterglow still. Imports append in selection order until the timeline fills. Choose a library item to append it again.
2. Select a clip on the timeline. Use the ruler to seek, then split, reorder, duplicate or remove. The inspector controls the source start, duration, Fit or Fill and audio. Fit adds black bars. Fill crops centrally.
3. Select landscape, vertical or square and 720p or 1080p. **Video** exports the full timeline as H.264 MP4 with AAC when audible tracks exist. **Frame** exports the playhead frame as PNG at the chosen canvas resolution.
4. Open **Exports** for progress, cancellation, download and removal. Removing a clip from the timeline preserves its original. The source can be deleted once it is off the timeline and no active job needs it.
5. To resume an interrupted upload, select the original file again within 24 hours. The app checks a fingerprint, resumes confirmed parts, then prepares the preview. Keep this device awake for active encodes.

### Limits of this milestone

- MP4/MOV, H.264 SDR with square pixels, up to 1080p60, 5 minutes and 500 MB per file. Convert HEVC or HDR phone video before import.
- JPEG, PNG or static WebP up to 25 MB and 24 MP. The output canvas is opaque. Use a flat source for predictable results with transparent assets.
- Up to 20 clips, 60 seconds, 30 fps and 1 GB of distinct original inputs per export. A new photo starts at 5 seconds. A new clip consumes up to the remaining duration.
- One saved timeline per account and storage mode. Manual editing and rendering work without a Gemini key. Keep both local ports private and use trusted source media.
- Remotion Player uses lightweight previews. FFmpeg reads the originals. Colour, audio timing and closely spaced variable-rate frames may differ between proxy and export. Confirm quality before production.

## Storage and recovery

New installations use `.editori/`. Existing installations automatically reuse their previous catalogue directory. Set `EDITORI_DATA` to override the location. The data directory contains account, session, usage and library state in SQLite and one generated directory per asset or job. Data stays there after restarting. Keep this directory private. Back it up while the media service is stopped. Clearing browser site data signs you out. Saved timelines, originals and exports remain in the local catalogue.

`server/main.ts` owns HTTP endpoints and validates commands. `server/storage.ts` handles 8 MiB parts, resumable sessions and private file access. `server/queue.ts` snapshots jobs to disk, limits simultaneous native tasks and requeues interrupted work on startup. `server/media.ts` invokes FFprobe and FFmpeg, maps video and audio for each cut and checks output dimensions, duration, streams and digest. `shared/contracts.ts` defines the frame and asset limits used by both services.

Use **Exports** to remove finished outputs and **Media** to remove unused originals. Only incomplete transfers are expired automatically. Local source preparation can temporarily use space for both the parts and assembled original. Leave sufficient room for previews and output files.

## Optional Cloudflare R2 storage

The local API can use a private R2 bucket. Rendering still runs on the computer. No Cloudflare resources are created by starting this project.

1. Set up a private development bucket and a bucket-scoped R2 credential with object read and write access. Keep the bucket name and account consistent for the lifetime of its local database. Set a separate `EDITORI_DATA` directory for a different bucket.
2. Copy `.env.example` to `.env.media` and provide the four R2 settings there. Never put them in a public frontend variable. Leave all four blank for disk mode.
3. Edit the sample CORS policy in `r2-cors.json` to match the actual editor origin before applying it to the development bucket. For example, if `PORT=3001` use `http://127.0.0.1:3001` and remove unused origins. Allow range reads and signed part PUTs. Expose `ETag` so the upload client can confirm completed parts. Configure abandoned multipart cleanup as a backstop. Keep public bucket access off.
4. Restart both services. The editor indicates R2 storage in the header. Uploads go directly to the bucket using short-lived part URLs. The API completes the upload, fetches temporary inputs when needed, then stores private previews and results in R2. The local SQLite catalogue remains necessary. Switching storage modes does not migrate existing projects.

### Verify R2

- `npm run test:r2` runs Cloudflare's local Miniflare S3 endpoint with synthetic credentials. It restarts the API during an upload, checks signed access, exports one source twice in parallel and checks cleanup. The simulated bucket is temporary.
- `npm run test:r2:live` and `npm run benchmark:r2:live` use the private development bucket configured in `.env.media`. Set the editor's `PORT` in the shell first. The live checks use a fresh SQLite catalogue and generated object keys. They perform real bucket operations and attempt to delete their own fixtures. After interruption check for test objects or incomplete uploads. Existing local assets are never migrated automatically.
- Each successful direct PUT returns a part ETag. SQLite stores it with the part checksum for resume. The service verifies the fingerprint against the downloaded original, generates previews, and publishes outputs to private objects. Workers download distinct originals to private temporary folders and send the result back to the coordinator for publication. Allow up to 1 GB of source scratch space per export plus room for outputs and ingest. Source uploads and output files persist until removed through Editori.

See [Cloudflare S3 setup](https://developers.cloudflare.com/r2/get-started/s3/), [local R2 simulation](https://developers.cloudflare.com/r2/local-development/), [signed URLs](https://developers.cloudflare.com/r2/api/s3/presigned-urls/) and [bucket CORS](https://developers.cloudflare.com/r2/buckets/cors/).

## Running the services independently

Use `npm run web` for the UI or `npm run media` for the media server. The optional settings FFPROBE_PATH and FFMPEG_PATH can point at executable files when they are outside PATH. Use `npm run format` to format the sources. The folders `app/`, `server/` and `shared/` are the implementation. The architecture handbook describes future hosting, access controls, recovery and release gates.
