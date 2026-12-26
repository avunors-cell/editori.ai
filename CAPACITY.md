# Concurrent rendering capacity before distributed workers

This historical run used four total admission slots. See the [distributed worker run](LOAD-TEST.md) for current behavior.

Measured 26 December 2026 on an AMD Ryzen 7 170 with 16 logical CPUs, 15.3 GiB RAM, Windows 10.0.26300, Node v26.5.0 and FFmpeg 9.0.

**Four simultaneous 60-second 1080p exports completed in 80.847 seconds** using Cloudflare's local R2 simulator and four worker slots. All four downloads passed validation. This is the largest concurrency tested and the software ceiling. The hardware saturation point is unknown.

## Capacity for customers

The editor has one shared library and no user isolation. A client in this test means one simultaneous HTTP export request with its own job ID. Keep it single-user until access controls, separate project ownership and storage authorization are implemented.

The editor defaults to two active media tasks. Four exports can be active or waiting in total. With an idle queue and six simultaneous requests, two began immediately, two waited, and two received HTTP 429. Preview preparation shares the same worker slots. Set `CUTROOM_CONCURRENCY=4` to allow all four accepted exports to start together when resources permit.

At the measured full-minute batch rate, four slots produced 2.97 one-minute exports per minute, equivalent to about 178 per hour if sustained. For comparison, 1,000 users exporting one minute each over eight hours would average 125 exports per hour. A one-hour spike of the same demand would require 1,000 per hour. The test does not establish sustained capacity for either case. It reused a prepared source, omitted independent uploads and real network latency, and measured a single batch at each load. Measure sustained traffic and queue wait times on the actual host before promising a user count.

## 12-second 1080p exports

| Worker slots | Simultaneous requests | Completed | Rejected | Last ready on disk | Last ready with simulated R2 |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 1 | 1 | 0 | 8.733 s | 9.220 s |
| 2 | 2 | 2 | 0 | 9.314 s | 11.800 s |
| 4 | 4 | 4 | 0 | 11.899 s | 16.687 s |
| 2 | 6 | 4 | 2 | 18.890 s | 23.652 s |

For the six-request test with simulated R2, the first two jobs completed at 11.697 and 12.038 seconds. The other two started as those slots freed up. Across the disk and simulator batches, 22 short outputs passed and four requests were deliberately rejected at the queue limit.

## Method and scope

- The [runner](scripts/pipeline.mjs) creates a fresh local catalogue, generates an H.264 motion test pattern and AAC audio, and uploads it using the application client. Each concurrent job uses a slightly different trim of that original. FFmpeg encodes 30 fps H.264 at CRF 19, veryfast, three encoder threads per job, with stereo AAC.
- Timing runs from the start of the HTTP burst to the last accepted job reporting ready. It includes queueing, fetching input, encoding, verification and publication. The runner samples the queue roughly every 80 ms. It downloads and fully decodes each result afterwards and verifies its checksum, video codec, dimensions, frame count, audio codec and duration.
- The minute test used a temporary directory on a second local drive. The 41.33 MB source upload took 4.336 seconds and preparation took 17.123 seconds before the four requests. The batch used local Miniflare, local SQLite and native CPU rendering. No production R2 or Cloudflare-hosted computing was measured.
- Reproduce with `npm run benchmark:concurrent`, `npm run benchmark:r2` and `npm run benchmark:r2 -- --minute`. The [README](README.md) explains private bucket setup and opt-in live tests.

Raw measurements for [disk](concurrent-results.json), [simulated R2](concurrent-r2-local-results.json) and [four full-minute exports](concurrent-r2-local-minute-results.json) include per-job times. The separate [single-job benchmark](BENCHMARK.md) used a different run and workload.
