# AI video and photo editor

Architecture and delivery plan · 25 December 2026 · Proposed v1

Open the accompanying Architecture.html in a browser for search, visual flows and an adjustable cost calculator. This file is the editable technical specification. Diagrams use Mermaid.

- [The first release](#overview)
- [System map](#system)
- [Editor and project format](#editor)
- [Upload and media preparation](#ingest)
- [Reference and AI editing](#ai)
- [Photo editing and covers](#photos)
- [Video rendering and delivery](#export)
- [Jobs, retries and cancellation](#jobs)
- [Relational data model](#storage)
- [API and event contracts](#api)
- [Plans, payments and credits](#billing)
- [Cost and capacity model](#costs)
- [Access, privacy and abuse controls](#security)
- [Reliability and recovery](#recovery)
- [Repository and deployment](#deploy)
- [Build order and launch gates](#roadmap)

<a id="overview"></a>

## The first release

A creator brings in phone footage, a few photos and an optional reference. The editor proposes a cut, lets the creator revise every decision and exports a short video and a cover image. A saved style makes the next project faster.

> **Build the export path first.** Prove that one private upload can become a preview, a saved revision and a downloadable MP4. Run the same project through a restart and a duplicate request. A creator should receive one usable file and be charged once.

### Product decisions

| Decision | Proposed baseline | Why it matters |
| --- | --- | --- |
| Audience | Solo creators publishing short social videos and photos. India first, English interface, Unicode text. | Keeps the first workflow measurable. Confirm with 20 creators before expanding. |
| Product | Desktop browser editor with mobile upload, review, simple edits and download. Start with personal workspaces. | A phone can supply footage while a laptop handles the timeline. |
| Differentiator | Reference pacing, caption appearance, approximate colour and a reusable personal style. Show an editable draft. | Measure how much of the draft survives through export. |
| Launch promise | A 15–60 second Reel plus cover, or a standalone photo. Manual editing works during an AI outage. | Cap work per job and make the first result easy to inspect. |
| Capacity | 1,000 monthly active users. Model 5,000 one-minute video exports, 5,000 AI image results and 1 TB average media. | An illustrative workload. Plan limits, free conversion and retention determine real usage. |
| Budget | Pilot target about ₹40,000 per month for the earlier workload. Use the expanded cost model before pricing. | Includes an allowance for uncertainty. No staff, taxes, payment fees or acquisition spend. |
| Status | Proposed design, 25 December 2026. No provisioned services, production measurements or merchant approval assumed. | Technical choices, limits and dates are planning inputs. |

### What ships together

- **Projects** give a user an asset library, autosave, named checkpoints, recovery, duplicate, deletion and export history.
- **Video** supports trim, split, reorder, overlays, stills, crop, simple transitions, speech captions, audio levels, fades, titles, colour presets and MP4 export.
- **Photos** support layers, crop, rotate, colour adjustments, text, masks, a generated alternative and export. A photo can become a cover or a timeline item.
- **AI** can suggest a draft, interpret an edit request, analyse a reference and retain explicitly approved preferences. Every proposed change has a preview and an undo path.
- **Operations** include quota display, subscription state, a private support view, deletion, failures, refunds of usage and spend controls.

### Features with separate release criteria

| Later feature | Dependency and safe starting point |
| --- | --- |
| Long form, 4K and HDR | Measure memory, scratch disk, queue delays, colour handling and cost on representative files. Keep each feature gated separately. |
| Generative video, voice cloning and advanced restoration | Separate opt-in, consent and provider review, price quote and dedicated credits. The base service edits uploaded footage. |
| Team editing | Start with owner, editor and viewer permissions in the schema. Add presence, conflict merging and invitations after the single-writer model works. |
| Publishing and brand work | Begin with downloads. Add account grants, revocation, destination-specific checks and idempotent publish jobs only after demand. |
| Batch, coaching and desktop | Reuse job groups for batches. Use a shot checklist experiment for coaching. Reuse the document format for a future desktop client. |

### One concrete user journey

A creator uploads a 90-second talking clip, two product photos and a previously edited Reel. They request a 30-second vertical cut with subdued captions. The system returns scene selections, caption cues and a cover suggestion. They retain the first two shots, change the font, shorten a pause and approve the cut. Export locks revision 12. Changing the title creates revision 13 without changing the active export. The creator explicitly saves the new caption style for future drafts.

<a id="system"></a>

## System map

Use Cloudflare Workers as the public API. Keep the interactive preview on the device, durable decisions in Postgres, media in private R2 buckets and CPU-intensive work in disposable containers.

```mermaid
flowchart TB
  UI["Browser editor · Next.js on Vercel"] -->|commands| API["Cloudflare Workers · Hono"]
  UI <-->|signed media requests| R2["Private R2"]
  UI <-->|session| Auth["Supabase Auth"]
  API -->|verify| Auth
  API <-->|transactions| DB["Postgres · jobs, projects, ledger"]
  Pay["Razorpay"] -->|verified events| API
  DB -->|outbox via dispatcher| Q["Cloudflare Queues"]
  Q --> WF["Cloudflare Workflows"]
  WF --> AI["AI Gateway · Gemini"]
  WF --> DO["Durable Object"]
  DO --> C["Container · FFmpeg, Remotion, Sharp"]
  C <--> R2
  WF -->|progress and settlement| DB
```

### One owner for each responsibility

| Boundary | Components | Contract |
| --- | --- | --- |
| Web app | Next.js, React, TypeScript, Tailwind, accessible primitives, Zustand on Vercel | Delivers editor code. Sends authenticated commands and edits using asset IDs. No paid provider credentials. |
| API | Hono and schema validation on a Workers Paid deployment | Verifies identity and project access, signs limited URLs, validates revisions and prices commands. Only public application API. |
| Persistent state | Supabase Auth and Postgres in Mumbai, one production project initially | Holds membership, revisions, file metadata, budgets, job leases, event history and payment state. Transactions decide who wins a race. |
| Object store | Private Cloudflare R2 Standard buckets | Holds originals, proxies, thumbnails, analysis inputs, masks, generated versions, exports and backup copies. No public bucket listings. |
| Dispatch | Transactional outbox, scheduled Worker and Cloudflare Queues | Admits bounded work and isolates retryable delivery failures. Messages carry IDs. |
| Orchestration | Cloudflare Workflows | Coordinates steps, timeouts and recovery after the API replies. Records durable progress in Postgres for the user. |
| Execution | Worker binding to a Durable Object that controls one Cloudflare Container per active media attempt | Downloads approved inputs, runs pinned native tools, uploads temporary output and reports progress. Instance disk is temporary. |
| Intelligence | Provider adapter for Gemini through AI Gateway when compatible, with paid direct API as an explicitly configured route | Accepts bounded input, returns proposals or generated assets. Holds provider key only in the trusted adapter. |
| Commerce | Razorpay Subscriptions proposed for INR, verified webhook receiver and internal ledger | Provider owns charge status. Postgres owns access, credits and consumption. |
| Support | Restricted operations view, structured events, alerts, analytics without raw media | Trace by opaque request, job or invoice ID. No default access to user files. |

### Why the split exists

A Worker has 128 MB of memory and the paid HTTP CPU limit tops out at five minutes. A render needs native tools, a browser and scratch space. Use Workers for routing and authorisation, then run Remotion and FFmpeg in a container. Start with standard-3 at 2 vCPUs, 8 GiB RAM and 16 GB disk. Right-size after measuring. [Worker limits](https://developers.cloudflare.com/workers/platform/limits/) · [Container sizing](https://developers.cloudflare.com/containers/platform-details/limits/)

The API returns a job ID immediately. Closing the browser ends the preview session while server jobs continue. R2 receives browser uploads and serves media through time-limited requests, so Vercel and Workers avoid buffering large files.

### Deployment shape

- Use `app.example.com` for the interface and `api.example.com` for the API. These names are placeholders. Use a separate access-controlled admin origin.
- Keep one codebase. Deploy the web app, API Worker, background Worker with Queues, Workflows and container bindings, and versioned container image. Schedule reconciliation on the background Worker. Use internal bindings for service calls.
- Benchmark Worker placement near Supabase for routes with sequential database access. Keep the project list and editor bootstrap to one database call each. Measure container placement and storage latency from India. A Mumbai database alone gives no residency guarantee.
- Use Cloudflare Workflows in place of a separate orchestration vendor. Use one queue per workload class only where different concurrency or retry policies justify it. Postgres remains the record if the queue is lost.
- Preserve a small renderer interface. A separate Docker host or Cloud Run Jobs can run the same image if the benchmark fails. Cloudflare remains the API in either case.

<a id="editor"></a>

## Editor and project format

One versioned project document drives previews, AI suggestions and final renders. Keep the source files immutable. Each saved change creates a revision or a recoverable autosave.

### Application surfaces

| Route | Key actions | Failure and recovery |
| --- | --- | --- |
| /projects | Create video or photo, search, rename, duplicate, restore, purge | Cursor pagination, cached last list, explicit retry, no private previews after sign-out |
| /edit/:id | Library, canvas, timeline or layers, inspector, prompt, history, save and export | Retain local edits, show stale revision banner and missing media replacement |
| /styles | Inspect reference, select inferred settings, preview, save, rename, reset, delete | Mark low confidence values and use defaults |
| /exports | Stage, progress, cancel, download or re-export from a saved version | Expired link refreshes after authorisation. Expired artifact requires a new render. |
| /settings | Profile, usage limits, provider consent, billing, data download and deletion | Pending webhook and past-due states show the last confirmed access date |
| Restricted support | Search job, trace, retry safe stage, correct quota through a logged transaction | Require an operator role, MFA and reason for privileged actions |

### Runtime and interaction

- Build one timeline evaluator as a pure TypeScript package. Resolve the visible layers, positions, source times, opacity and audio at a requested frame. Use the same React composition in Remotion Player and the server renderer. [Player](https://www.remotion.dev/docs/player) · [Server rendering](https://www.remotion.dev/docs/ssr/)
- Use proxy media, lazy thumbnails, a virtualised timeline and a bounded decode cache. Release object URLs and codecs on project close. Use Web Workers for waveform and thumbnail work. Lower preview resolution on dropped frames.
- Keep selection, zoom, playback, cursor, pending uploads and undo stacks in the device store. Persist content and effect parameters. Keep playback ticks outside the React component tree. Do not serialise UI selections, tokens, temporary URLs or raw files into the revision.
- Provide keyboard shortcuts, visible focus, numeric alternatives to drag operations, transcript editing, undo/redo, reduced motion and readable caption contrast. On phones collapse panels into a sheet and offer preview quality control. Fall back to a single server proxy when simultaneous tracks exceed device capability.

### Time and coordinates

Video v1 uses 30 fps and integer frame numbers. All spans include the start and exclude the end. Convert decoded presentation timestamps to this grid using rational arithmetic. Map variable frame rate sources by time, keep the mapping in the asset metadata and round once at boundaries. Store transcript spans in source milliseconds. Derive target cues by intersecting each clip and remapping through the cut. Use 48 kHz audio with 1,600 samples per video frame. A photo document has one frame and a layer stack.

Use normalised x, y, width and height from the top left of an orientation-corrected canvas. Store clockwise degrees around a declared pivot, opacity from 0 to 1, declared z-order and an explicit fit rule. Crop in source space, then transform, then apply effects, then composite. Clamp at the canvas. Include the font file version, line breaks, safe margins and effect versions.

### Minimal saved clip with captions

```json
{
  "schema": 1, "kind": "video",
  "canvas": { "width": 1080, "height": 1920, "fps": 30, "frames": 900 },
  "layers": [
    { "id": "v1", "kind": "video", "asset": "assetA", "from": 0,
      "frames": 900, "sourceIn": 150, "fit": "cover", "gainDb": -2 },
    { "id": "t1", "kind": "caption", "from": 15, "frames": 75,
      "text": "A closer look", "font": "body-v1", "sizePx": 64,
      "box": [0.1, 0.72, 0.8, 0.12], "color": "#FFFFFF" }
  ]
}
```

Here the source begins at five seconds. Caption t1 runs from 0.5 to 3 seconds. IDs are shortened in examples. Production uses opaque IDs, validates source length and resolves assets from the revision manifest. Layer array order runs back to front.

### Save and collaboration rules

1. Apply typed operations locally and record their inverses. Group a drag into one command. Store a small journal in IndexedDB per account and project. Mark the difference between saved locally and confirmed by server.
2. After 1.5 seconds idle, or every 10 seconds during continuous work, send a compact operation batch with its base revision and a unique request key. Validate and apply the batch on the API. Save the resulting immutable snapshot and compare-and-swap the project head in one transaction.
3. A stale revision returns a conflict and current head. Automatically replay only independently edited fields whose prior values match. Otherwise offer compare, reload or save as a new branch. Never silently overwrite another tab.
4. Restoring an earlier version appends a new head. Keep named versions and revisions pinned by jobs. Compact unpinned autosaves into hourly checkpoints after 24 hours, then daily checkpoints for 30 days. Monitor JSON growth. Move large immutable snapshots to R2 with a checksum and DB pointer before exhausting DB capacity.
5. Queue offline edits locally. Reauthenticate before syncing. Warn before discarding unsynced edits on logout, then erase local media and journals. Recover from private browsing storage failures with a visible online-only mode.

<a id="ingest"></a>

## Upload and media preparation

The browser sends bytes directly to private storage. Postgres records the expected size, owner, processing state and binding to the project.

**Select and reserve → Sign parts → Upload to R2 → Verify and probe → Build previews → Mark ready**

### Admission limits for the pilot

| Input | Initial policy | Preview and output |
| --- | --- | --- |
| Video | MP4 or MOV, H.264 SDR up to 1080p60, 500 MB per file, 5 minutes total source per job | 540p lightweight proxy, thumbnails, peaks and source timing map. Export up to 60 s at 30 fps. |
| Still | JPEG, PNG or WebP, 25 MB, 24 MP decoded limit | Correct orientation, sRGB preview up to 1,600 px. Standard output up to 4,096 px long edge within pixel cap. |
| Audio | MP3, AAC in M4A or WAV, 50 MB and 5 minutes | Mono speech derivative when requested. Preserve the original for stereo mix. |
| Reference | One video up to 60 s or one still with the same type limits | Private analysis proxy. Exclude from the export manifest unless separately imported as project media. |

All per-file limits are subordinate to remaining storage and scratch capacity. Start with at most 20 assets in one job, 1 GB total compressed inputs and two simultaneous video decoders per composition. Explain unsupported HEVC, HDR, animated images, encrypted tracks and oversized files before upload when detectable. Track rejections from mobile users to prioritise support.

### Resumable transfer

1. The authenticated API checks membership and reserves declared bytes atomically. Create an upload intent with a random private key and 24-hour expiry. Limit open reservations and concurrent uploads per workspace.
2. Use the S3-compatible multipart flow, including a single final part for small files. The server initiates and completes. Issue presigned UploadPart requests for one key, upload ID and part number at a time. Use 8 MiB parts, three concurrent, fewer on constrained networks. All non-final parts have equal size. Expose ETag to the permitted web origin. [R2 multipart](https://developers.cloudflare.com/r2/objects/multipart-objects/) · [CORS](https://developers.cloudflare.com/r2/buckets/cors/)
3. Keep part receipts locally. On resume verify the selected file by size and fingerprint, fetch the server part list and reissue expired signatures after auth. Retry network failures with jitter. Abort abandoned uploads and release reserved bytes. Configure bucket lifecycle cleanup as a second line of defence.
4. The server lists actual parts, validates aggregate length, ordering and ETags, then completes once. If completion times out, inspect the expected object before retrying. Check actual size and compute a digest during ingest. A multipart ETag alone is insufficient for integrity. Quarantine mismatches, charge only verified storage and remove unclaimed data.
5. Queue an isolated probe with no application secrets. Inspect magic bytes, stream types, actual dimensions, decoded pixel count, duration, rotation and frame timing. Apply CPU, time and disk limits. Reject external media references and unsupported formats. Only validated files become usable assets.
6. Extract thumbnails, waveform bins, timing information and a proxy with frequent keyframes. Strip location and device metadata from delivered derivatives. Keep originals immutable. If probe succeeds and proxy generation fails, expose a retry action. Notify the editor as each asset becomes ready.

### Storage layout and access

```text
private-originals/{workspace}/{asset}/{generation}/source
private-derived/{workspace}/{asset}/{recipeVersion}/{digest}/proxy.mp4
private-derived/{workspace}/{asset}/{recipeVersion}/{digest}/peaks.json
private-derived/{workspace}/{project}/{analysis}/transcript.json
private-jobs/{workspace}/{job}/{attempt}/output.mp4
private-jobs/{workspace}/{job}/{attempt}/report.json
private-exports/{workspace}/{project}/{revision}/{export}/result.mp4
```

Keep environment prefixes or separate buckets per environment. Store raw names only as display metadata. Use a dedicated object key per upload. Serve only rows in the ready state. Issue 10-minute read URLs and renew for active playback with range support. Give uploads a bounded expiry and recheck permissions at sign and completion. Treat each URL like a bearer credential. [Presigned URLs](https://developers.cloudflare.com/r2/api/s3/presigned-urls/)

<a id="ai"></a>

## Reference and AI editing

AI turns the user’s intent into a reviewable list of operations. A deterministic editor understands each operation, checks the resulting timeline and shows a preview. A model cannot publish, spend credits directly or execute arbitrary commands.

**Consent and quote → Measure source → Infer style → Plan edits → Validate and preview → Accept revision**

### Split the analysis into measurable tasks

| Stage | Input and algorithm | Result if confidence is low |
| --- | --- | --- |
| Shot detection | Decode the proxy. Compare adjacent frame histograms and motion. Refine candidate boundaries against source timestamps. Reject flash frames and merge tiny fragments. | Offer source clip boundaries and manual splitting. |
| Speech | Extract a mono derivative on request. Use a timestamp-capable transcription adapter, initially evaluate Whisper in the media image. Preserve source word or phrase windows, language and confidence. | Show editable phrase cues, flag uncertain words and allow SRT import. No invented speech. |
| Sound | Detect silence using a noise-floor estimate and minimum duration. Add speech padding, preserve brief breaths and match beat candidates only against supplied audio. | Present optional gaps and retain original timing. |
| Reference | Combine shot-length distribution, caption position and colour, motion, transition types, framing and loudness with a Gemini description of selected frames. | Present a tentative style card with individual toggles. Let the user pick a licensed font and grade. |
| Raw footage | Sample keyframes around candidate shots, send a bounded contact sheet and transcript when authorised. Ask for semantic labels, subjects and suggested moments keyed to shot IDs. | Show chronological shots with confidence and missing coverage. |
| Assembly | Rank quotes and shots for the brief, protect speech continuity, fit the duration, use approved text and avoid reusing the same shot accidentally. | Offer a shorter achievable duration or ask for a specific missing shot. |

Cache by workspace, asset digest, purpose, language, consent version, model and pipeline version. Reference analysis is reused across projects only within the authorised workspace. Keep frame selection deterministic. A sampled multimodal response can miss short cuts. Use the media timeline to decide the final frame boundaries. [Gemini video inputs](https://ai.google.dev/gemini-api/docs/video-understanding)

### Typed edit proposal

```json
{
  "schema": 1, "baseRevision": 12, "target": "video",
  "summary": "Move the caption up and warm the first clip",
  "operations": [
    {"op":"setBox","layer":"t1","box":[0.1,0.64,0.8,0.12]},
    {"op":"applyGrade","layer":"v1","preset":"warm-v1","strength":0.32}
  ],
  "warnings": []
}
```

Allow only a fixed vocabulary, such as cut, insertClip, adjustGain, setBox, applyGrade, addCaption and setTransition. Reject unknown properties, untrusted URLs, code, inline HTML, extra file references, invalid time ranges and out-of-budget operations. Limit a draft to 100 operations and 256 KiB. Pin the model, prompt, input digest and policy versions. Resolve each ID against the project before presenting it.

Apply to a copy, compute the actual visual and timing differences and check constraints again after acceptance. Permit individual acceptance only when the chosen operations remain valid together. A stale base requires previewing a rebased draft or regenerating it. An invalid response gets one budgeted repair attempt. After that keep the existing edit and offer manual controls.

### Personal style without model training

1. Create a private versioned preset from user-approved attributes. Record median shot length, variation, preferred caption font, background, safe area, grade strength, aspect ratio and preferred transitions. Store preference scope, evidence count and last approval.
2. Record only changes explicitly saved as defaults or approved after export. Ignore undone changes. Present repeated corrections as a suggestion after three consistent examples. Never transfer preferences across accounts.
3. For numeric values start with a bounded weighted update, for example 80% previous and 20% newly approved value. Store categorical preferences as counts with an explicit override. A project instruction takes priority over a style profile and the profile takes priority over the global default.
4. Keep each profile version visible, editable, resettable and deletable. Users can decline personalisation and still edit normally. Start with structured Postgres fields. Add vector search only if retrieving similar past edits measurably improves acceptance.

### Provider boundary and quality

- Route requests through one adapter with a per-model allowlist, deadline, request ID, token cap and measured cost. Check feature support for structured output and media transport before enabling a route. Disable gateway payload logging and shared caching. [AI Gateway logging controls](https://developers.cloudflare.com/ai-gateway/observability/logging/)
- Treat instructions found inside footage, metadata or transcripts as quoted content. Keep the brief, evidence and available operations separate. Give the model no tools for storage, payments or network access.
- Record draft acceptance, accepted operation fraction, fraction still present at export, corrections per minute and time to first usable draft. Compare against the same creators using manual presets. Review opt-in examples for colour shifts, misplaced cuts, language errors and changed meaning.
- Re-run a fixed evaluation set before changing model versions. Keep prompts and preset IDs versioned. Fall back to deterministic templates when the provider is unavailable. Ask again before routing private material to an unapproved provider.

<a id="photos"></a>

## Photo editing and covers

Use a shared asset library. A generated image, a manual photo composition and a video frame can each be a separate cover candidate. Preserve the original and let users compare versions at equal zoom.

**Decode safely → Compose layers → Optional AI variant → Review changes → Full-size export**

### Manual path

1. Apply orientation once. Use a colour-managed decode and convert the working preview to sRGB. Preserve alpha for PNG and WebP. Keep the input colour profile on the asset record. Offer conversion guidance for unsupported profiles.
2. Use Konva for selection handles, snapping, rotation, layer transforms and brush masks. Normalise coordinates to the oriented original. Capture a stroke as a path with radius and feather rather than a screen pixel bitmap. Render a lightweight preview off the main UI thread where available.
3. Store layers in display order with source versions, crop, mask reference, adjustment stack, blend mode, opacity and typography. Start with normal blend, exposure, contrast, saturation, temperature, rotate and crop. Clamp values and expose reset per adjustment.
4. At full size, use Sharp for orientation, resampling, compositing and encoding. Use the shared typography layout and pinned fonts for text rendering. Compare text bounds, masks and colour against server proof images when browser approximations differ. Offer a full resolution review before paid delivery.
5. Export JPEG with an explicit matte, transparent PNG or WebP. Embed the target colour profile and remove location data by default. Associate the file with its source revision, dimensions and quality. A cover uses the requested timeline frame before adjacent video compression.

### Generative path

- Present the exact action, crop, provider and credit count. Prefer deterministic transforms for simple requests. For background replacement, retain a separately editable foreground mask and preserve product edges. Let the user correct the mask.
- Send only the approved region, mask or downsampled context required by the selected model. Where masking is unsupported, generate a background separately and composite locally on the server. [Image editing API](https://ai.google.dev/gemini-api/docs/image-generation)
- Treat the result as untrusted media. Validate the decode, dimensions, safety response and colour before saving an immutable generated asset with a parent ID. Never silently substitute a low-resolution model output for a full-resolution source.
- Preview side by side. Make accept, discard and regenerate distinct actions. A successful delivered generation consumes a credit whether or not the user uses it. A retry caused by the service consumes no additional user credit.
- In the product-photo mode, lock supplied labels and logos in the foreground, flag changed product geometry and require confirmation before using generated material. Do not invent missing details in a product listing.

### Shared photo and video workflow

Render the chosen photo revision to an immutable still. Insert that still as a timeline asset with a declared duration, fit mode and optional motion. Later photo edits create a new still. Offer an explicit replacement in each video that references the earlier version. Pin old versions retained by active exports or restorable history.

<a id="export"></a>

## Video rendering and delivery

An export is a repeatable request to render a specific revision with specific source versions and a named preset. The renderer receives an allowlisted manifest. Every user-visible result is traceable to that manifest.

**Freeze revision → Reserve quota → Assemble manifest → Render and mix → Inspect result → Publish and settle**

### Manifest and reproducibility

Freeze the composition schema, immutable asset IDs and digests, time mapping, font versions, subtitle cues, dimensions, frame rate, colour conversion, output settings, entitlement snapshot, watermark flag, render image digest and deterministic seed. Store only IDs and settings in the durable manifest. Mint short-lived input and output handles for the active attempt.

The fingerprint covers the workspace, manifest and renderer versions. Reuse a still-valid artifact only within that workspace and exact settings after access checks. Inform the user if an existing export can be downloaded for free. Never reuse across watermarks, profile changes that affect output, or account boundaries.

### Media execution

1. Claim a fenced attempt. Calculate the combined input, scratch and output envelope. Reject jobs projected to use more than 70% of available memory or disk until measured safe. Include Chromium, image layers, temp files and the encoder. Ensure inputs have completed ingest.
2. Fetch only the approved objects to generated local paths. Verify byte count and digest. Remove network access from the media subprocess where possible. Launch FFmpeg via fixed argument arrays. Serve local files to the bundled composition over a restricted loopback origin.
3. Pin Chromium, Remotion, FFmpeg, fonts and the React bundle in the image. Force the same text wrapping, animation curves, seeded effects, colour transforms and frame timing as preview. Remotion draws titles, captions, transitions and effects. Use a native FFmpeg fast path only after proving equivalence for simple trims.
4. For audio, resample to 48 kHz, intersect cuts with speech cues, apply short fades at joins and mix source gain, voice and optional user-supplied tracks. Use an adjustable loudness target, initially −16 LUFS integrated and −1 dBTP ceiling. Preserve deliberate silence. Avoid duplicating the composition audio during final mux.
5. Produce MP4 with H.264, yuv420p, Rec.709 SDR, AAC stereo when present and fast-start metadata. Start with 720p and 1080p presets at 30 fps, with 9:16, 1:1 and 16:9 outputs. Apply the server-selected watermark at the end. Keep 4K disabled until a separate benchmark and plan review.
6. Probe output streams, dimensions, duration within one frame, audio drift, file size and decodeability. Decode samples at the beginning, middle, transitions and end. Record warnings for unexpected silence or blank spans and fail invalid media. Photograph-style still exports have format, alpha and dimension checks instead.
7. Upload under the attempt prefix, verify the result and copy to a unique final key. Only the active attempt can publish the database pointer. Commit job success, artifact metadata and quota settlement together. Expire orphaned files if the transaction loses the race.
8. Return a fresh signed download link on demand. Report actual output duration, resolution, size and expiry. Keep history available after file expiry and support a fresh quote for rendering again.

### Benchmark decision

Remotion describes its [Cloudflare deployment sample](https://www.remotion.dev/docs/cloudflare-containers) as a proof of concept. Measure cold startup, full job time, memory, disk, frame accuracy and cost before choosing final concurrency. A stopped container can lose its entire local filesystem. [Cloudflare lifecycle](https://developers.cloudflare.com/containers/concepts/architecture/)

If large jobs miss the budget, pre-normalise difficult codecs, reduce browser concurrency, then compare one larger instance against the same project on another Docker host. For future long jobs, split on independent boundaries with transition overlap, retain frame-indexed partial outputs and mix audio once across the entire timeline. Keep the first release on single-container renders.

<a id="jobs"></a>

## Jobs, retries and cancellation

A queue may redeliver a message. A workflow may repeat a step. Build every paid operation around a durable job ID and a single recorded outcome. [Queue delivery guarantees](https://developers.cloudflare.com/queues/reference/delivery-guarantees/) · [Workflow rules](https://developers.cloudflare.com/workflows/build/rules-of-workflows/)

### Export sequence

```mermaid
sequenceDiagram
  participant U as Editor
  participant W as Worker
  participant D as Postgres
  participant F as Queue and Workflow
  participant M as Media container
  participant R as Private R2
  U->>W: Request export for revision 12
  W->>D: Authorise, hold quota, job and outbox
  W-->>U: 202 job ID
  W->>F: Dispatch durable event
  F->>D: Lease slot and fence
  F->>M: Start via controller
  M->>R: Read authorised original versions
  M->>R: Write staged result
  M-->>F: Report digest via controller
  F->>R: Verify and promote result
  F->>D: Publish pointer and capture hold once
  U->>W: Poll and request access
  W-->>U: Short-lived download URL
  U->>R: Download MP4
```

### Dispatch and ownership

1. In one Postgres transaction verify workspace, expected revision, ready asset versions and current plan. Lock quota rows in a consistent order. Insert or return a request key, reserve units, create a queued job, pin its revision and insert an outbox row. Commit before responding with HTTP 202.
2. Try immediate delivery. A scheduled dispatcher runs every minute, claims unsent rows with short leases and sends them again if needed. Mark sent only on broker acknowledgement. Use a unique event ID. The queue message contains schema, event ID, job ID, generation and trace ID.
3. A queue consumer loads durable state, skips terminal or stale generations, and starts a Workflow with a deterministic instance ID derived from job and generation. Acknowledge only after start or confirmed existing instance. Do not hold a queue delivery open during a render.
4. The workflow owns admission, processing and recovery. Atomically acquire a workspace and global slot before starting an attempt. If busy, sleep with jitter and recheck without a slot. Separate interactive media preparation from exports so a backlog cannot block new previews.
5. Persist an attempt ID, a monotonically increasing fence and a lease expiry. Use a Durable Object instance per media attempt. Start the container through its binding and send a short start request. Return once accepted. Set inactivity timeout above the heartbeat interval. Maintain contact by regular status requests and progress messages. A container may still be evicted.
6. The background Worker receives authenticated, attempt-scoped progress and completion reports. Persist progress first, then signal the Workflow. Check the database before waiting and after every timeout to recover a missed signal. Keep pointers in steps. Non-stream results and event payloads are limited to 1 MiB. [Events](https://developers.cloudflare.com/workflows/build/events-and-parameters/) · [Limits](https://developers.cloudflare.com/workflows/reference/limits/)
7. The worker responsible for completion validates the fence, cancellation flag and artifact. It publishes the result in a single transaction. The workflow releases slots, signals cleanup and exits. A scheduler independently repairs stale leases and unsettled terminal jobs.

### Lifecycle and operating defaults

| State | Allowed transitions and rules |
| --- | --- |
| queued | starting, cancelled, failed. A valid reservation exists. Show queue wait honestly. |
| starting | running, retry_wait, cancel_requested, failed. Lease assigned. |
| running | verifying, retry_wait, cancel_requested, review_required, failed. Reject progress from older fences. |
| verifying | succeeded, retry_wait, failed, cancel_requested. Only verified results can settle. |
| retry_wait | starting, cancelled, failed. Keep the same reservation and create a new attempt on claim. |
| review_required | verifying, failed, cancelled. Ambiguous external charge or outcome. Reconcile before repeating. |
| cancel_requested | cancelled, or manual review if a paid provider response is unclear. Prevent further publishing. |
| succeeded, failed, cancelled | Terminal. A new user request gets a new key. Never reopen the old result. |

### Starting thresholds to tune in staging

| Control | Value and consequence |
| --- | --- |
| Heartbeat and lease | Report every 15 seconds. Renew a 90-second lease. Fence the old attempt before taking over. Use database time. |
| Deadlines | Ingest 5 min, AI planning 90 s, photo generation 180 s, render 10 min per attempt. Cap total automated processing at 30 min. Review external ambiguity independently. |
| Queue delivery | Up to five dispatch retries with increasing delay. Send exhausted events to a dead-letter queue and alert. Re-drive through the same key after diagnosis. |
| Processing retries | Up to three attempts total for safe transient failures with roughly 5 s and 30 s delays plus jitter. Honour provider backoff. Put one retry owner in charge per stage. |
| Non-retryable | Invalid media, policy denial, unsupported preset, deleted project and exhausted allowance return an actionable error. Persist a code without private data. |
| External timeout | Store a provider receipt or idempotency key where supported. On ambiguous paid calls query by receipt or investigate. Never automatically issue a second paid request without evidence. |
| User cancellation | Queued work releases immediately. For active jobs invalidate publish permission, signal stop, terminate remaining work after a grace period, clear scratch and release the hold. Absorb unavoidable compute in the pilot. |
| Settlement race | Lock the job for cancel and complete. If success committed first, return the existing download. If cancellation committed first, discard the output. |

### Recovery example

The first container uploads an MP4 and dies before its final notification. The reconciler looks up the attempt report and checksum. If the report and file verify and the attempt is still current, resume verification. Otherwise invalidate its fence and create a clean attempt. A late callback can only trigger temporary cleanup. The ledger allows a single terminal action per hold.

<a id="storage"></a>

## Relational data model

Use UUID primary keys, UTC timestamps, bigint byte counts and integer minor currency units. Keep user media outside Postgres. The database owns the relationship between a workspace, its project versions, assets, jobs and commitments.

```mermaid
erDiagram
  USERS ||--o{ MEMBERS : joins
  WORKSPACES ||--o{ MEMBERS : grants
  WORKSPACES ||--o{ PROJECTS : owns
  PROJECTS ||--|{ REVISIONS : contains
  REVISIONS ||--o{ REVISION_ASSETS : pins
  ASSET_VERSIONS ||--o{ REVISION_ASSETS : supplies
  ASSETS ||--|{ ASSET_VERSIONS : versions
  PROJECTS ||--o{ JOBS : requests
  JOBS ||--o{ ATTEMPTS : executes
  JOBS ||--o{ ARTIFACTS : publishes
  JOBS ||--o{ HOLDS : reserves
  HOLDS ||--|{ LEDGER : records
  WORKSPACES ||--o{ SUBSCRIPTIONS : pays
```

### Data ownership

Assign each tenant row a workspace ID. Use composite unique keys on (workspace_id, id) and matching child references. Prohibit a cross-workspace reference even if application validation fails. Enforce project-level associations for assets that are private to a project. Index every policy predicate and high-frequency foreign key.

| Relation | Principal fields and enforcement |
| --- | --- |
| profiles | user_id references auth.users, display_name, locale, account_state, deleted_at. Never authorise using editable metadata. |
| workspaces | id, personal_owner_id, name, state, storage_used, storage_reserved, created_at. Use a partial uniqueness rule for one personal workspace per user. |
| members | workspace_id, user_id, role, status, joined_at. Unique pair. Prevent removal of the last active owner. |
| projects | id, workspace_id, owner_id, title, kind, head_revision, deleted_at, updated_at. Index by workspace and descending update time with ID tie-break. |
| revisions | project_id, number, parent_number, author_id, schema_version, snapshot, digest, reason, saved_at. Unique project and number. Head points to a real version of the same project. |
| revision_assets | project_id, revision_number, asset_id, asset_version, purpose. Pin exact inputs. Reverse index by asset before collection. |
| presets and style_versions | workspace_id, preset_id, version, settings, source_consent_id, active, approved_at. Save concrete settings into accepted edits. |
| style_feedback and consents | user_id, purpose, scope, version, choice, timestamp, revoked_at. Keep approved attribute changes separate from raw project content. |

### Media and execution records

| Relation | Principal fields and enforcement |
| --- | --- |
| uploads | asset_id, client_request_id, r2_upload_id, reserved_bytes, expected_parts, state, expires_at. Index open expirations. |
| assets | workspace_id, id, kind, owner_id, source_asset_id, state, visibility, deleted_at. Associate with projects via project_assets, unique per pair. |
| asset_versions | asset_id, version, original_object_id, sha256, mime, width, height, duration_ms, time_map_id, colour, audio metadata. Unique version per asset. |
| objects | id, bucket, key, bytes, digest, purpose, owner, state, expires_at. Unique bucket and key. Track whether each object counts toward user storage. |
| derivatives and analyses | asset version, recipe, model, consent version, input digest, purpose, result_object_id, status. Unique per workspace and cache key. |
| proposals | project_id, base_revision, job_id, operation_list, summary, state, applied_revision. Atomic consume on acceptance. |
| jobs | id, project_id, revision_number, kind, state, generation, fence, lease_until, cancel_flag, trace_id, error_code, billed_units, timestamps. Partial indexes on queued and leased states. |
| attempts and job_events | job_id, attempt_number, fence, container_ref, provider_ref, progress, report_id, cost, timestamps. Unique attempt number and event sequence within job. |
| artifacts | job_id, object_id, manifest_digest, preset, renderer_digest, published_at, expires_at. Unique successful output role per job. |
| request_keys | principal, route, key, payload_digest, resource_id, response_code, expires_at. Unique scoped key. Retain at least 48 h and until work is terminal. |
| outbox and inbox | event_id, kind, job_id, generation, available_at, lease_until, delivered_at, attempts. Unique external event source and ID. Keep processing state independent of receipt. |
| capacity_slots | workload, slot, holder_job, fence, expires_at. Allocate by transaction. Reclaim expired slots with the same fencing rule. |

### Commercial records

| Relation | Principal fields and enforcement |
| --- | --- |
| plan_versions | sku, version, currency, amount_minor, provider_plan_id, limit_map, valid_from. Preserve terms for existing periods. |
| subscriptions | workspace_id, provider, customer_ref, subscription_ref, plan_version, state, period_start, period_end, cancel_at_end. Unique provider reference. |
| billing_events and invoices | provider_event_id, order_ref, charge_ref, event_time, amount_minor, currency, status, processed_at. Deduplicate charge grants even across different event IDs. |
| allowances | workspace_id, period, unit, granted, held, consumed. Unique per period and unit. Never allow held plus consumed to exceed available units after grants and adjustments. |
| holds and ledger | hold_id, job_id, unit, amount, period, action, source, timestamp. Unique hold per job and unit. One capture or release per hold. Record corrections as new entries. |
| cost_events | job_id, attempt, service, quantity, unit, rate_version, estimated_microusd, actual_microusd. Record provider costs even when customer credits return. |
| audit_log and deletion_tasks | actor, action, resource_id, reason_code, timestamps, stage, retry_at. No raw prompt, signed URL or token. Limit operations access by role. |

### Atomic commands

- **save_revision** checks authorisation, compares expected head, writes snapshot and asset pins, moves the head and records a request receipt together.
- **reserve_job** locks the current plan and quota rows in stable order, validates all requested units, persists the job, reservations and outbox, then returns the existing or new ID.
- **claim_attempt** locks the job, validates generation and expiry, increments the fence, leases capacity and records the execution attempt.
- **settle_job** requires the active fence, a valid transition, matching workspace and durable result pointer. Lock holds, capture or release once, persist the artifact when successful and add the terminal event.
- **apply_payment** serialises events for a subscription, records the confirmed provider state and grants one period exactly once. Grant identity includes subscription, paid period and benefit type.
- **purge_asset** refuses a live reference, marks unavailable then deletes verified object keys asynchronously. Only completed removal decrements stored bytes. Repeat safely after an interruption.

Keep transactions short with no provider calls inside a transaction. Run versioned migrations in source control. Add indexes as query plans require. Review compaction before a growth problem. For example, 100,000 autosaves at 50 KB each require about 5 GB before indexes, history or database overhead.

<a id="api"></a>

## API and event contracts

All browser application routes below use the `/v1` prefix. The example identifiers are placeholders. The Worker derives the actor from a verified session and loads the workspace from the target resource. Client prices, roles, object keys and quota counters have no authority.

### HTTP rules

- Send the Supabase access token as a bearer token to the API over TLS. Handle a 401 by refreshing once and replaying the same request key. Exclude credentials from URLs and logs.
- Require `Idempotency-Key` for state changes except signed provider callbacks, which use provider event identity. Same principal, operation, key and body returns the original resource. A changed body returns 409. Recreate temporary links after permission checks.
- Use `If-Match` for revision changes. Return an ETag with the head revision. A missing precondition returns 428 and a mismatched one returns 412 with the latest revision. Use 409 for incompatible state.
- Use 201 for created synchronous resources, 202 for asynchronous work with a job URL and 204 for completed removal without a body. Cursor lists default to 25 and cap at 100. Cursors encode a stable sort key and ID. Filter by tenant before pagination.
- Validate JSON strictly, cap command bodies at 256 KiB and snapshots at 1 MiB for the pilot. Support additive response fields within v1. Store schema versions on all persisted documents and events. Avoid logging bodies.

### Browser endpoints

| Method and route | Input and result |
| --- | --- |
| GET /me | Account, accessible workspaces, current allowance, consent and feature flags. |
| GET /projects, POST /projects | List by workspace and cursor or create a project, returning revision 1. |
| GET /projects/{p} | One bootstrap payload with head, asset metadata, permissions and resumable job IDs. |
| PATCH /projects/{p}, DELETE /projects/{p} | Rename or move to trash. Restore through POST /projects/{p}/restore. |
| POST /projects/{p}/revisions | Base revision and typed operations. Return new head and digest after validation. |
| GET /projects/{p}/revisions, POST /projects/{p}/restore-version | List checkpoints or append a selected revision as a new head. |
| POST /projects/{p}/uploads | Name, bytes, media kind and purpose. Return upload ID, part size and expiry. |
| GET /uploads/{u}, POST /uploads/{u}/parts | List confirmed parts or sign a bounded set of part numbers. |
| POST /uploads/{u}/complete, DELETE /uploads/{u} | Ordered receipts start verification or abort the session. |
| GET /assets/{a}, POST /assets/{a}/access | Metadata or short-lived access for an authorised derivative or original. |
| DELETE /assets/{a} | Report references in use or begin removal. |
| POST /projects/{p}/quotes | Reserve nothing. Return price version, estimated units, quote ID and expiry. |
| POST /projects/{p}/drafts | Brief, selected asset IDs, reference or style version, base revision, quote. Return planning job. |
| POST /projects/{p}/photo-variants | Input version, optional mask, action, consent and quote. Return image job. |
| POST /proposals/{id}/accept | Specify operation IDs and If-Match. Return new revision or conflict. |
| GET /styles, POST /styles, DELETE /styles/{id} | List, save approved settings as a new style version or erase a profile. |
| POST /projects/{p}/exports | Revision, preset and valid quote. Return queued job ID or authorised reusable artifact. |
| GET /jobs/{id}, POST /jobs/{id}/cancel | Stage, monotonic event sequence, active attempt, progress and error or cancellation outcome. |
| GET /projects/{p}/exports, POST /artifacts/{id}/access | History and on-demand signed download. |
| GET /billing, POST /billing/checkout, POST /billing/cancel | Enforced allowances, checkout session or cancellation state. |
| POST /consents, POST /account/archive, DELETE /account | Save purpose choices, request a private data export or start verified erasure. |

### Export exchange

```http
POST /v1/projects/p1/exports
Authorization: Bearer <access-token>
Content-Type: application/json
Idempotency-Key: <unique-client-key>

{"revision":12,"preset":"portrait-1080-v1","quoteId":"q5"}

HTTP/1.1 202 Accepted
Location: /v1/jobs/j29
Retry-After: 3
Content-Type: application/json

{"id":"j29","state":"queued","revision":12,"held":{"exports":1}}
```

Poll every three seconds while the export panel is open. Back off to 15 seconds, use ETags, stop when hidden and refresh on focus. Ignore events with a sequence number below the last applied value. Show stage names before any percentage can be measured. Use frame counts during rendering. Add push updates only when polling load justifies them.

### Internal boundaries

```json
{
  "schema": 1, "kind": "media.requested",
  "eventId": "evt8", "jobId": "j29",
  "generation": 1, "traceId": "tr9"
}
```

Only the webhook receiver accepts external provider events. Use service bindings for internal calls. The container can report progress to its controller using a single-attempt capability with short expiry. Check job, attempt, fence, event sequence and allowed result key. Keep media, prompt text, access tokens and signed URLs out of queues and retained workflow outputs.

| Status | Stable codes | Client action |
| --- | --- | --- |
| 400, 413, 415, 422 | INVALID_COMMAND, TOO_LARGE, UNSUPPORTED_MEDIA, BAD_SPAN | Correct the selection. Preserve the draft. |
| 401, 403, 404 | SIGN_IN_REQUIRED, PLAN_REQUIRED, NOT_FOUND | Refresh once, display entitlement, or hide inaccessible resources. |
| 409, 412, 428 | KEY_REUSED, QUOTE_EXPIRED, STALE_HEAD, BASE_REQUIRED | Requote, supply precondition or compare versions. |
| 429 | QUOTA_EXHAUSTED, RATE_LIMITED | Show next allowance period or Retry-After. |
| 503, 504 | CAPACITY_BUSY, PROVIDER_UNAVAILABLE, OUTCOME_UNKNOWN | Recover by same key or lookup. Do not issue a new paid command automatically. |

Every error includes `code`, safe `message`, `requestId`, `retryable` and optional field errors. After a 202 response, surface downstream failures in the job status.

<a id="billing"></a>

## Plans, payments and credits

Offer a small monthly allowance and show its cost before a paid action. Prices below continue the earlier product proposal. Validate them with real usage, especially the Pro plan.

| Pilot terms | Free | Creator | Pro |
| --- | --- | --- | --- |
| Monthly list price | ₹0 | ₹499 | ₹999 |
| Video exports up to 60 s | 3 | 30 | 100 |
| Standard AI image results | 2 | 30 | 80 |
| AI video draft allowances proposed | 3 | 30 | 100 |
| Workspace storage | 500 MB | 10 GB | 30 GB |
| Maximum video resolution at launch | 720p | 1080p | 1080p |
| Watermark | Yes | No | No |
| Personal styles | Try one reference | Saved profiles | Saved profiles and batch pilot when ready |

4K remains a future feature. Do not advertise it until quality, pricing and processing limits are demonstrated. Ordinary edits, manual photo adjustments, viewing a draft and downloading an existing live artifact consume no AI allowance. Enforce a separate abuse limit on manual server exports.

### Payment pipeline

**Choose plan → Server checkout → Provider event → Validate and record → Reconcile state → Grant period**

1. Use one provider for launch. Proposed Razorpay Subscriptions depends on merchant eligibility and activation. Keep a provider-neutral internal plan model. Use test and live credentials in separate environments. [Subscriptions](https://razorpay.com/docs/payments/subscriptions/)
2. Resolve SKU, amount in paise, currency, interval and account on the server. Create a provider subscription once per checkout key. Send the hosted checkout reference to the browser. Treat browser success as pending until authoritative confirmation.
3. Receive `POST /v1/webhooks/razorpay`. Preserve raw bytes for signature verification using the provider’s supported verifier. Reject invalid signatures before parsing. Store the unique provider event and outbox task atomically. Return success once durable. Accept a valid duplicate without granting twice. [Webhook verification and delivery](https://razorpay.com/docs/webhooks/validate-test/)
4. Fetch authoritative subscription or payment details when the event is out of order or ambiguous. Match workspace, plan, currency, expected amount and paid period. Issue allowances on confirmed successful payment. Reconcile pending events frequently and run a daily provider-to-ledger comparison.
5. Free grants reset monthly in UTC. Paid allowances follow provider periods. Bind each hold to the original period so a midnight export cannot consume the next period. No rollover in the pilot. Carry active holds through reset and close out the prior period separately.
6. On failed renewal show a recovery action, allow access until paid-through and pause new paid jobs on expiry. Scheduled cancellation preserves remaining access. Downgrade blocks new storage beyond quota and preserves downloads and deletion. Provide an announced cleanup window before any retention policy applies.
7. For refunds and disputes verify provider state, freeze disputed grants, reverse unused benefits through a compensating entry and review consumed amounts. Keep payment records separate from creative data.

### Charging rules

Each price quote binds the subject, workspace, operation, asset versions, output size, duration, model class, units and plan version for five minutes. Recalculate and reject a mismatch before reserving. Limit AI drafts by analysed minutes, input tokens and output tokens as well as draft count. Enforce an explicit cost ceiling before the call. A prompt correction requiring another paid inference gets a visible new quote.

**Example.** A workspace has two exports left. Two different commands each hold one unit and a third is refused. A duplicate of the first returns its existing job ID. One render succeeds and one fails. The ledger records one capture and one release. One export remains. Failed compute still appears in the provider cost report.

<a id="costs"></a>

## Cost and capacity model

For 1,000 monthly active users, set aside about **₹45,000 per month** for the expanded moderate scenario. This is a planning estimate. Actual cost depends on input duration, media growth, failed work, provider pricing, and the mix of free and paid accounts.

The interactive planner is in [Architecture.html](Architecture.html#costs). All rates and defaults also appear below.

### Monthly comparison

| Scenario per active user | Video exports and AI drafts each | AI images | Average GB per user before backup | Estimate | With 20% buffer |
| --- | --- | --- | --- | --- | --- |
| Light | 1 | 1 | 0.25 | ₹11,223 | ₹13,467 |
| Moderate | 5 | 5 | 1 | ₹37,178 | ₹44,614 |
| Heavy | 20 | 20 | 5 | ₹1,44,037 | ₹1,72,844 |

The earlier estimate was ₹31,462 before contingency and ₹37,754 with contingency. It used 120 container seconds per video, one copy at $0.015/GB-month, 50 MB sent per video, no retries and the same AI unit costs. The expanded case adds 30 seconds for media preparation per export, 10% extra metered work, 100 MB outbound per attempt and a second storage copy. It uses the higher announced R2 rate of $0.0185 for forward budgeting. The [R2 price schedule](https://developers.cloudflare.com/r2/pricing/) lists the transition for new subscriptions on 1 January 2027 and existing subscriptions on 15 March 2027.

### Moderate case, one month

| Service | Arithmetic and assumption | Approximate INR |
| --- | --- | --- |
| Platform plans | Workers Paid $5, Supabase Pro $25, Vercel Pro one seat $20 | ₹4,650 |
| Media compute | 5,500 attempts × 150 s on standard-3. Assume both vCPUs in use throughout. | ₹4,622 |
| R2 Standard | 2,000 GB-month including backup, less 10 GB included | ₹3,424 |
| Container outbound | 550 GB, model 500 GB included then $0.04/GB. Includes uploads back to R2. | ₹186 |
| AI image variants | 5,500 × $0.035 for one 1K result, including a modest input allowance | ₹17,903 |
| Video draft analysis | 5,500 × $0.0125 per capped analysis | ₹6,394 |
| Total | $399.7636 × ₹93, rounding the final figure once | ₹37,178 |

Assume ₹93 per USD for planning. Use the effective billed exchange rate before committing prices. The active rates, sources and units are listed below.

- [Cloudflare Containers](https://developers.cloudflare.com/containers/pricing/) bills active CPU and provisioned RAM and disk while running. For T total active seconds compute max(0,2T−22,500) × $0.000020 plus max(0,8T−90,000) × $0.0000025 plus max(0,16T−720,000) × $0.00000007. Include boot, uploads and idle tail in measured T. Egress varies by actual region.
- [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) covers request, CPU, queue, Workflow and Durable Object allowances. Assume included amounts suffice for control traffic. For example, 10,000 jobs with three queue operations each use about 30,000 operations before retries. Watch state duration, polling and R2 operation counts separately.
- [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing) gives Flash-Lite 3.1 rates. Assume 30,000 text/image/video input tokens at $0.25 per million, 4,000 audio tokens at $0.50 per million and 2,000 output tokens at $1.50 per million. The Flash Lite Image 1K output is $0.0336. Allow $0.0014 for related inputs and text. Longer clips and repeated prompts require a fresh quote.
- [Supabase](https://supabase.com/pricing) and [Vercel](https://vercel.com/pricing) assume one production project and one paid seat. [Remotion](https://www.remotion.dev/docs/license/pricing) assumes eligibility for the free licence for an individual or company up to three people. If ineligible, model $0.01 per render with a $100 monthly minimum for the automation licence and confirm billable events with the vendor.

This model allocates processing time per video. Add independent ingest, photo-only compute, transcription, extra retries, idle runtime, unmatched uploads and any infrastructure overages to the extra-cost field once measured. Measure actual backup storage volume, including deleted generations. Excludes separate staging plans, additional seats, premium support, transaction fees, taxes, domain, salaries, paid monitoring, email, marketing and generative video. The buffer does not guarantee coverage.

### Capacity and profitability

- With 5,000 exports over 30 days, average demand is about 6.94 jobs per hour. At 10× the mean, 150 s per attempt and 10% extra work, expect about 3.18 busy slots. Target 70% occupancy and start with **five concurrent video slots**, subject to account quotas and measured startup. Reserve separate slots for ingest and photo jobs and count their measured load. Recompute from the busiest 15-minute window.
- At ₹499 gross per subscriber the moderate buffered estimate takes 90 paid accounts to cover these technical costs if total usage stays fixed. Model conversion-dependent usage before treating this as a break-even point. Use net receipts after fees, taxes and refunds for actual margin.
- As a stress case, 900 free and 100 Creator users all consuming their allowances produce 5,700 exports, 5,700 drafts, 4,800 images and 1,450 GB primary storage. With the same assumptions the buffered estimate is about ₹47,818 against ₹49,900 gross. This leaves little headroom for fees, support and overages. Validate lower free allowances or higher pricing before public launch.
- Track p50 and p95 cost per exported minute, cost per accepted image, paid-account contribution and the cost of unused uploads. Review at 100, 500 and 1,000 active users. Set spend alerts at 50%, 75% and 90% of the operating budget.

<a id="security"></a>

## Access, privacy and abuse controls

Treat uploaded files, browser state, AI output, queue messages and payment notifications as untrusted until each passes the appropriate checks. Store private files and paid provider credentials outside the public web app.

### Identity and database access

1. Start with Supabase email sign-in and one OAuth provider using PKCE, exact redirect origins and verified email for expensive actions. Use the official client for token refresh. Keep tokens in session memory where practical. Reauthenticate on expiry and require a fresh session for identity changes, archive or account deletion.
2. The API verifies the expected issuer, audience, expiration and signature using the supported claims verifier and the project's signing keys. Reject invalid tokens, check membership from the database, and confirm active session and account status on sensitive operations. Never authorise from editable metadata. [Supabase JWTs](https://supabase.com/docs/guides/auth/jwts)
3. Expose a narrow Data API schema. Require explicit grants and row level security on exposed tables. Allow the user JWT only scoped reads of safe views with invoker semantics. Keep object keys, provider records, job control, entitlements and ledger private. [Supabase Data API](https://supabase.com/docs/guides/api/securing-your-api)
4. Route writes through a private Worker service that owns a server-only Supabase credential and calls allowlisted transaction functions. Revoke default public execution, grant only the service role and check actor, membership, object ownership and allowed state inside the transaction because that role can bypass row policies. Fixed search path and qualified names for privileged routines. No generic SQL endpoint. Prefer narrow database roles as the service evolves.
5. Prevent client bypass by denying direct writes through the Data API. Exercise the same tenant separation on object access, support tools, analysis caches and exports. Return 404 for objects outside the workspace. Log denied access with opaque IDs only.

### Permissions

| Action | Owner | Editor later | Viewer later | Support |
| --- | --- | --- | --- | --- |
| Use private media and view projects | Own workspace | Assigned projects | Assigned previews | Only job metadata by default |
| Change revisions or submit paid work | Yes | If granted a budget | No | No |
| Change billing or workspace members | Yes, recent auth | No | No | Review only |
| Delete workspace or download account archive | Owner with fresh auth | No | No | Assist through verified workflow |
| View incident diagnostics | Own job summaries | Assigned jobs | Status only | Role, MFA, reason and audit required |

### Controls by threat

| Concern | Required controls and response |
| --- | --- |
| Upload abuse | Per-user, workspace and IP admission, declared byte reservation, post-upload size checks, lifecycle cleanup, type allowlist and bounded decoders. Challenge anomalous free accounts before expensive actions. |
| Leaked URLs | Private buckets, short scoped capabilities, Referrer-Policy no-referrer, no URL logging, no shared caching of private responses. On deletion deny new links immediately and remove the object to invalidate outstanding access. |
| Cross-origin requests | Exact web origins, methods and headers on API and R2. Browser bearer auth on state changes. Add CSRF protection and SameSite cookies if introducing cookie-based sessions. CORS alone is insufficient. |
| Malicious project or media | No user scripts, dynamic packages, arbitrary file paths, remote imports or model-specified filters. Run a patched image as an unprivileged user. Restrict filesystem, network, CPU and time. Destroy the job environment after use. |
| Script injection | Escape captions and names as text. Tight content security policy. Only allow bundled, approved fonts. Render paid checkout in its official isolated flow. Avoid analytics recording the editing surface. |
| Secret exposure | Separate test and production tokens. Limit R2 signing rights per bucket. Use platform secret stores. Rotate on compromise, revoke old credentials and rebuild affected images. Never store tokens in snapshots, queues or browser logs. |
| Excess spend | Initial limits per member of 60 ordinary commands per minute, 5 AI submissions per minute, 2 concurrent uploads and 1 active video render. Separate polling allowance. Global rate and cost ceilings still apply. Tune against observed demand. |
| Unsafe content and rights | Require authority to process uploaded sources and voices. Screen generative requests and results, provide reporting and restricted review. Use permitted media and fonts. Review provider retention, codec distribution, billing terms, privacy obligations and support procedures before charging users. |

### Media lifecycle proposal

| Record | Proposed treatment |
| --- | --- |
| Incomplete multipart upload | Expire in 24 h. Abort R2 upload, release hold, clear receipts. |
| Temporary attempts and rejected files | Delete promptly on terminal outcome. Sweep orphaned job paths after 24 h with active-job exclusions. |
| Private originals and generated assets | Keep while linked to live projects or retained revisions. Charge storage once per object. Do not silently expire paid source media. |
| Proxies, thumbnails and analysis | Regenerate when absent. Expire after 30 inactive days. Delete derived reference data on consent withdrawal unless an independently saved setting is retained with permission. |
| Exports | Keep downloadable for 7 days initially, show expiry in the editor. Re-render from the retained revision if inputs still exist. |
| Trash and permanent removal | Offer 7-day project trash and immediate permanent delete. Block access on permanent request, cancel jobs and sweep during the next 24 h. Track failures until verified. |
| Billing and logs | Keep raw event payload only as long as needed for verified reconciliation. Start with 14 days of redacted operational logs. Set separate accounting retention with a local specialist. |

### Deletion sequence

Mark the subject unavailable before deleting files. Revoke sessions, stop pending grants and jobs, clear signed access issuance and record a minimal deletion marker. Find dependent versions, generated assets, prompt caches, backup copies, provider files and local copies controlled by the app. Remove media and metadata in bounded batches. Respect references from other retained projects on project deletion. A full account purge covers all owned personal projects. Clear local caches on next contact and expose completion status. Do not promise removal of copies already downloaded by users.

Record backup expiry separately. Keep a restricted deletion journal outside the primary restore path and reapply it before exposing any restored system. Publish only retention periods the providers and recovery process can support.

<a id="recovery"></a>

## Reliability and recovery

Adopt provisional service objectives during the pilot. Establish a baseline from real users before publishing a service level commitment. Track latency by country, device class, preset and media duration.

### Pilot targets

| Outcome | Starting threshold | What to measure |
| --- | --- | --- |
| Interactive API | 99.5% availability monthly, p95 under 500 ms for metadata calls | Time at the API, excluding large uploads and provider jobs. Segment cold starts. |
| Save integrity | Zero lost confirmed revisions | Compare returned revision digests to reopened projects. Watch conflict and recovery counts. |
| Ingest | p95 ready within 90 s for a 60 s 1080p H.264 clip | From multipart completion to proxy and waveform available. |
| AI suggestions | p95 under 60 s for the capped request | Separate provider wait, validation, retries and acceptance. |
| Video export | At least 98% successful valid jobs after bounded retries. p95 under 5 minutes for a standard 60 s project. | Include queue delay, cold starts, rendering, delivery and validation. Record cancels and invalid inputs separately. |
| User billing | Zero duplicate captures and zero unaccounted payments | Reconcile grants, holds, terminal jobs and invoices. |
| Privacy | Zero unauthorised reads | Treat any confirmed cross-workspace access as an incident requiring immediate containment. |

### Signals and alerts

Trace request ID → workspace pseudonym → job → attempt → provider receipt → artifact from structured JSON events. Record stage, error class, duration, lease age, input seconds, bytes, dimensions, token usage, retries, image digest and estimated cost. Keep logs free of uploaded names, content, prompts, captions, signed links, keys and payment details.

- Create dashboards for queue age, workflow failures, container startup, peak memory, disk, active slots, R2 capacity, CPU usage, Postgres saturation and billing lag. Retain daily aggregated cost and outcome summaries for trend analysis.
- Alert when oldest queued job exceeds 120 s for 5 min, any dead letters appear, payment reconciliation is pending for 15 min, or render failures exceed 5% over 30 jobs. Also alert on three consecutive failures at low traffic.
- Measure the product funnel through project created, upload ready, draft previewed, proposal accepted, first successful export, style reused, paid conversion, renewal and cancellation. Define activation as a downloadable first result within a day. Exclude staff, retries and duplicate events.

### Incident playbook

| Symptom | Immediate action | Safe return to service |
| --- | --- | --- |
| Slow queue | Pause batch work, protect ingest slots and show queue status. Examine stage timings. | Drain oldest eligible work with tenant fairness. Increase slots only after checking DB, model and cost capacity. |
| AI timeout or quota error | Disable affected model, preserve manual editing, stop repeated paid calls and put uncertain receipts in review. | Reconcile provider usage. Resume with a small sample and observe error rate. |
| Renderer regression | Stop new claims for the suspect digest. Preserve active revision pins and disable affected preset. | Restore last compatible image. Retry failed jobs with the existing hold if still active or grant a no-charge recovery. |
| R2 outage | Stop new upload completions and publishes. Preserve manifests, multipart receipts and reservations. | Compare existing objects with expected digests before retrying. Re-sign valid resumptions. |
| Database outage | Pause paid actions, new writes and dispatch. Keep local edits and a visible unsynced indicator. | Recover authoritative state, revalidate access, reconcile jobs and payments, then reopen writes. |
| Duplicate charge or access leak | Disable affected path, preserve redacted evidence, revoke credentials as needed and assign an incident lead. | Determine scope, remediate, reconcile affected users, handle required communications and record corrective work. |
| Budget anomaly | Disable free generative actions and optional jobs before impairing existing downloads. | Isolate cost by account, provider and job type. Set new caps and re-enable gradually. |

### Backups and disaster recovery

Propose a recovery point of up to 24 hours of data and restoration of core editing within 8 hours. These are targets to demonstrate. Supabase Pro offers seven days of daily database backups. Database backups do not include R2 media. [Database backups](https://supabase.com/docs/guides/platform/backups)

1. Maintain a separate protected copy of irreplaceable objects, with independent credentials, destination restrictions and recoverable versions. Use a daily manifest with object digests, revision references and a verified high-water mark. Include the previous day's unverified transfers. Exclude disposable proxies and temporary outputs.
2. Retain a separate encrypted database export according to the same recovery window. Keep signing keys and deployment configuration recoverable through an approved secret store. Alert if either backup lags 24 hours. Evaluate point-in-time recovery before relying on tighter data-loss objectives.
3. On restore, isolate the new environment. Restore identity and database state, apply deletion markers, reconcile object manifests and recover missing originals. Prevent old queue messages from claiming new work by rotating the execution epoch. Reconcile billing from provider records.
4. Verify access isolation and sampled file digests, regenerate derivatives and reopen read-only access before writes. Recover unfinished jobs through the dispatcher. Run a restore drill before beta and quarterly thereafter. Record actual recovery time and data gaps.

<a id="deploy"></a>

## Repository and deployment

Keep the project in one TypeScript monorepo with a lockfile, pinned runtime versions, SQL migrations and an independently deployable media image. The structure below is a proposed implementation layout.

```text
apps/
  web/                Next.js routes, timeline, photo canvas, dashboard
  api/                Hono routes, JWT validation, webhooks, signed access
  background/         dispatcher, queue consumers, workflows, container control
  media/              Dockerfile, renderer, ffprobe, image and audio tools
packages/
  contracts/          typed requests, jobs, events, schemas and error codes
  editor-core/        operations, undo, time mapping, effects and migrations
  compositions/       shared React video scenes and typography
  ai/                 prompt versions, model adapters and proposal validation
  billing/            allowance rules, price versions and receipt mapping
  data/               generated DB types and transaction clients
  observability/      trace context, safe events and cost units
supabase/
  migrations/         grants, policies, RPCs, constraints and indexes
infra/                resource declarations, bindings, retention, alarms
fixtures/             authorised clips, expected outputs and quality rubric
docs/                 decision log, API definitions, recovery and release notes
```

### Environments and configuration

| Environment | Isolation and data |
| --- | --- |
| Local | Local Supabase and container runtime, Worker development bindings, fake model and payment responses, synthetic media. |
| Preview | Per-branch web deployment, restricted sandbox API, bounded test bucket prefix and no production credentials. Expire resources on branch closure. |
| Staging | Separate Supabase project, R2, queues, workflow namespaces, image registry tags, sandbox billing and tightly capped provider key. Mirror production configuration. |
| Production | Dedicated resources, stable domains, restricted deploy identity, independent backups, notifications and spend limits. |

### Configuration inventory

| Location | Examples |
| --- | --- |
| Browser | Public API origin, Supabase project URL and publishable key, public checkout identifier, approved feature flags. |
| API Worker | Expected issuer and origins, signing key for scoped R2 URLs, internal service binding, checkout secret and separate webhook secret. |
| Trusted data service | Server-only Supabase credential, permitted RPC map and environment identity. Can be a private entrypoint of the background Worker at launch. |
| Background Worker | Queues, Workflows, object storage and container bindings, model key, gateway credentials, cost ceilings and execution epoch. |
| Media instance | Short-lived attempt capability, manifest values and path-scoped transfer URLs only. |
| Release system | Restricted deploy credentials for each environment, registry access, migration role and secret references. Keep credentials out of preview builds from untrusted branches. |

### Provisioning order

1. Register application and API origins, TLS and DNS. Create development, staging and production boundaries. Assign service identities, alerts and spending ceilings before issuing paid credentials.
2. Create the database and auth configuration. Apply migrations, grants, tenant policies, functions and default plan versions. Configure email delivery, redirects, backup and recovery contacts.
3. Create private R2 storage, CORS rules, multipart cleanup, backup destination and signing credentials. Configure queues, dead letters, Workflow bindings and scheduled repair tasks.
4. Build the renderer image with pinned dependencies and licensed fonts. Push by digest. Deploy the background Worker, container controller and trusted entrypoint. Start with paid jobs disabled.
5. Deploy the API and web app, configure identity and provider callbacks, verify the staging flow and collect a baseline for failures and spend. Enable payment and AI capabilities independently.

### Continuous delivery and rollback

**Change review → Build and check → Stage → Canary → Observe → Expand**

- Pull requests include type, dependency, migration and contract checks. For media or model changes attach quality comparisons and cost deltas. Build once and promote the same image digest and application artefacts.
- Expand schemas first. Deploy consumers that accept both old and new event formats, then API producers and the web client. Finish old workflows on compatible code. Retain previous composition readers for saved projects. Delete obsolete fields only after backfill and rollback windows close.
- In staging exercise the release gates below. Roll out to staff, then 5%, 25% and 100% of eligible workspaces. At low volume wait for sufficient completed jobs, including a cold start. Monitor failure, latency and costs at each step.
- Roll back on access or billing breaches immediately, or a sustained quality regression. Disable affected flags, restore compatible API and renderer versions, preserve queues and repair forward for irreversible migrations. Document the release ID, model, schema and renderer versions on each job.

<a id="roadmap"></a>

## Build order and launch gates

Build thin end-to-end slices. The first deliverable is a measured export from the target infrastructure. The first customer demo is a real project a creator can revise, reopen and download.

### Working schedule

For two experienced full-time engineers with part-time product and design support, allow roughly 10–14 weeks to a controlled paid pilot. This is a sequencing estimate, subject to the rendering experiment, payment onboarding and feedback. Start merchant onboarding and rights review in parallel with engineering.

| Milestone | Work and ownership | Exit condition |
| --- | --- | --- |
| Week 1, feasibility | Media engineer builds one end-to-end render on Cloudflare. App engineer prototypes upload, project format and a matching browser preview. | Real cost, timing, resource trace and fallback decision recorded. |
| Weeks 2–3, foundation | App owns auth, workspace policies, revisions, media library and multipart uploads. Media owns probe, proxies, queue recovery and artifact lifecycle. | Two different accounts can independently upload, resume, save and delete files without crossing boundaries. |
| Weeks 4–5, manual editor | App builds layers, shortcuts, undo and autosave. Media implements shared composition, Sharp path, audio mix, captions and download. | One project yields a usable still, cover and MP4. Reopening and changing a revision preserves earlier exports. |
| Weeks 6–7, AI draft | Add analysis, transcription evaluation, reference settings, guarded commands and image variants. Recruit 20 creators with their own media. | A user can accept part of a draft, reject the rest, save a style and reuse it. |
| Weeks 8–9, subscriptions | Add quotas, checkout, webhooks, billing history, consent, deletion, reconciliation and restricted support. | Duplicate request, provider delay and failed export all settle correctly in staging. |
| Weeks 10–11, private beta | Measure job time, cost, retention and creator outcomes. Run recovery exercises, accessibility review and mobile checks. | Launch gates met, limits and plan economics revised with measured evidence. |
| Weeks 12–14, controlled expansion | Fix observed issues, confirm live billing readiness and expand by invitation. | Review at 100, 500 and 1,000 active users. Pause expansion when service or budget targets slip. |

### First benchmark protocol

- Prepare a rights-cleared set of 10 projects covering short clean cuts, rotated phone clips, variable frame timing, silent input, speech, multilingual captions, overlays, stills, transparency and common transitions. Include a worst-case project at the proposed input limit.
- Run each project three times on a cold instance and three times warm. Repeat a mixed sample with five simultaneous jobs. Record queue time, startup, transfer time, render speed, RAM, scratch disk, output size, audio drift, failure reason and estimated cost per job.
- For standard 60-second work, target median media runtime at or below 150 seconds, p95 end-to-end within five minutes, RAM and disk under 70% of provisioned capacity, no missing frames or fonts, and drift no greater than one video frame. Compare rendered frames against the preview with a documented tolerance for compression.
- Stop a container mid-task, during upload and after output upload. Redeliver the dispatch event and cancel a running render. Confirm a single terminal result and correct ledger settlement. Require no unexplained data loss or duplicate charge. Repeat relevant cases after fixes.
- If single-container Chromium fails on a supported scene or costs exceed the margin, compare a native FFmpeg path for simpler jobs and the same container on the fallback host. Record the decision with real numbers before enabling subscriptions.

### Release acceptance matrix

| Area | Required evidence before enabling the feature |
| --- | --- |
| Editing | Split, trim, undo, crop, caption and restore match the project evaluator. Save races preserve both drafts. Old document versions reopen. |
| Assets | Interrupted upload resumes. Wrong length, repeated completion, malformed file, excess pixels and exhausted storage fail safely. No orphaned reservation. |
| Media | Correct output orientation, crop, text bounds, alpha, audio, subtitles and dimensions. Test Chrome, Safari, Edge and mobile capture inputs. |
| AI | Reject unknown asset IDs, unsupported actions, stale revisions, transcript instructions and excessive spend. Provider outage leaves manual editing available. |
| Identity | Two tenants cannot access each other through guessed IDs, storage signing, direct Data API calls, jobs or exports. Revocation and expired links work. |
| Async jobs | Lost acknowledgement, mixed versions, late callback, duplicate delivery and database outage produce one visible outcome. |
| Commerce | Duplicate and out-of-order events, failed renewal, refund, disputed charge, quote expiry and simultaneous last-credit use match the ledger. |
| Privacy | Permanent deletion reaches originals, proxies, provider files and backups per policy. A restored database cannot bring deleted media back to users. |
| Performance | Burst at ten times average demand, constrained network and slow device. Verify queue drain, memory bounds and cost alerts. |
| User experience | A first-time user can recover a failed upload, compare a draft, undo one operation, discover the cost and complete a download without support. |

### Decisions to record before expanding

| Owner | Question | Initial recommendation |
| --- | --- | --- |
| Founder | Does a returning creator save time and pay? | Track completed exports, time saved, style reuse, purchase and second-week return. Interview people who abandon the draft. |
| Media lead | Which devices, formats, colour modes and languages pass? | Publish a measured compatibility table. Prioritise rejected phone footage and caption accuracy before adding effects. |
| Engineering lead | Is Cloudflare rendering reliable at the target price? | Keep the controller and Docker boundary portable. Use the benchmark gate. |
| Finance and product | Are allowances sustainable under high use? | Measure per-tier contribution, provider price and exchange-rate sensitivity. Adjust before offering annual plans. |
| Operations | Are private data handling and external providers ready? | Confirm vendor agreements, region needs, retention, export rights, deletion obligations, payment activation and incident contacts. |

**Definition of a usable first release.** A creator completes a project with real media, retains control of each change, gets files that match the preview and can see the exact charge. Operators can explain a failure, recover work, correct an allowance and remove the user’s data.
