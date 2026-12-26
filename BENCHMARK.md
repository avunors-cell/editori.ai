# Editori upload and render benchmark

## Final local run, 2026-12-26 UTC

The source was a 40.66 MB H.264 MP4 with 60 seconds of motion and an AAC test tone at 1920 × 1080 and 30 fps. The uploader took **1.007 s** to fingerprint, transfer and assemble it. Preparation took **13.776 s**, including source inspection, a thumbnail and a 5.06 MB preview. Media was ready after **14.78 s**. These import times come from a single upload.

| Export | Three render times (s) | Median | Frames/s | Playback speed ratio | Download median | File size |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 720p | 19.930 / 19.549 / 19.267 | 19.55 s | 92.1 | 3.07× | 126 ms | 16.30 MB |
| 1080p | 43.107 / 40.291 / 41.920 | 41.92 s | 42.9 | 1.43× | 402 ms | 48.89 MB |

Adding the measured import time to the median paired render and download time gives an estimated **34.46 s at 720p** and **57.06 s at 1080p** from file selection to local download. This excludes time spent editing. Each export reused the same prepared original.

## Earlier local run, 2026-12-25 UTC

The same machine, source, encoder and test order produced the following times before the final multipart integrity and temporary-file cleanup changes.

| Export | Three render times (s) | Median |
| --- | --- | ---: |
| 720p | 15.272 / 15.307 / 20.337 | 15.307 s |
| 1080p | 31.065 / 35.785 / 39.643 | 35.785 s |

That upload took 0.738 s and preparation took 10.734 s. Background load and CPU clock speeds were uncontrolled. The two runs show real timing variation, and the differences cannot be attributed to any single code change.

## What passed

- The regression suite uploaded JPEG, PNG, WebP, MP4 and MOV files using the editor's upload client and the real HTTP service. It checked source hashes, thumbnail delivery, preview seeking with HTTP ranges, full preview decoding, and retrieval of completed exports.
- Ten export cases covered portrait, square and landscape output, Fit and Fill, mixed video and photo cuts, short clips, mute, and PNG frame extraction. The suite checked decoded colour and audio samples across three clips. It exported the last timeline frame of both 24 and 60 fps sources.
- Fault tests covered missing and damaged parts, a corrupted file, resume after restart, repeated commands, invalid edits, cancellation, and deletion of a queued job after cancellation. The corrupt-file test deliberately triggers an FFprobe error.
- A separate mid-render restart produced one downloadable, fully decoded 150-frame MP4 with a matching digest. No abandoned MP4 remained in the job directory.
- An interactive browser check imported a half-second clip, previewed it, applied Fill and downloaded a 1080 × 1920 MP4. The downloaded file had 15 frames and matched the server checksum.
- All six benchmark downloads matched their SHA-256 digests and decoded successfully. Each contained 1,800 H.264 frames and a 48 kHz AAC track. Audio duration was checked to within one video frame.

## What changed

The renderer now decodes a short lead-in before trimming on the 30 fps timeline so a request for the final frame of a 24 fps source succeeds. It trims audio on the same time grid. Local multipart resumes compare chunk checksums, and assembly verifies the fingerprint. A retry uses its own working files and clears abandoned temporary files. The editor also handles short timeline labels, seeks after adding clips and stale responses from background updates.

## How to repeat the measurements

Use Node.js 24 or later with FFmpeg and FFprobe on PATH. In the project root, install dependencies with `npm ci` on a fresh checkout, then run the following commands separately.

```sh
npm run test:pipeline
npm run build
npm run benchmark
```

The [test runner](scripts/pipeline.mjs) generates media in a temporary directory, starts an isolated loopback server and uses a fresh disk library. It removes the test directory on exit. The benchmark overwrites [the raw measurements](benchmark-results.json). This report records the run dated above.

- **Host** — AMD Ryzen 7 170 with Radeon Graphics, 16 logical CPUs, 15.3 GiB RAM, Windows 10.0.26300, Node v26.5.0, FFmpeg 9.0.
- **Workload** — FFmpeg testsrc2, one 16:9 clip with Fit, three alternating pairs of sequential exports. CPU encoding used libx264, veryfast, CRF 19, three encoder threads and stereo AAC at 192 kb/s.
- **Timing** — From submission until the job reported ready, including queueing, input checks, encoding, verification and publishing. The client polled at 50 ms intervals. Download time ends when all bytes arrive. The independent checksum and full decode after download are excluded. Playback speed ratio is 60 seconds divided by median render time.
- **Scope** — One local machine, local storage and one job at a time. Footage complexity, concurrent work and networking can change performance. Cloudflare R2, hosted rendering and multi-user load were outside this run.
