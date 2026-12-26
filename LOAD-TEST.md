# 1,000 simulated export clients

On 26 December 2026, Editori accepted **1,000 requests**, completed **1,000 real MP4 renders** and verified **1,000 downloaded files**. The queue drained in **265.674 seconds**. The bottleneck was queue wait. Only four jobs could render concurrently.

## Results

| Metric in seconds | Median | 95th percentile | 99th percentile | Maximum |
| --- | ---: | ---: | ---: | ---: |
| Client request to acknowledgement | 2.207 | 2.994 | 3.063 | 3.076 |
| Job creation to worker claim | 131.140 | 249.850 | 259.144 | 261.571 |
| Claim through publication | 0.984 | 1.400 | 1.567 | 1.719 |
| Burst start through publication | 134.671 | 254.049 | 263.499 | 265.674 |

- **Throughput** averaged 225.84 short exports per minute, including cold start. The first result was ready at 4.573 s.
- **Autoscaling** started with two supervisors and zero render processes. Each supervisor launched two workers. The observed peak was four running jobs and 996 queued. Both pools returned to zero workers approximately 2.6 s after the last result. The test set idle time to 2.5 s.
- **Reliability** was 1,000 attempts, zero retries and zero failed jobs. Every download matched the byte count and SHA-256 digest recorded at publication. The native renderer probed each output and decoded a frame. The runner separately decoded 11 complete downloads.
- **Recovery checks** were separate from the timed burst. They exercised claim expiry, a stale result from an earlier attempt, retry exhaustion, concurrent claims, cancellation and admission limits.

## Scope

Each virtual client submitted one unique job ID via the actual editor HTTP API. The load generator released all requests together from a single process. The workload used one prepared two-second synthetic motion source and cycled through 31 trim positions. Each job invoked FFmpeg to encode a one-second 1280 × 720 H.264 clip at 30 fps with AAC. Job polling used the broker's aggregate demand endpoint at 400 ms intervals. Download verification happened after draining and is excluded from the timings.

The test used one Windows machine with an AMD Ryzen 7 170, 16 logical CPUs, 15.3 GiB RAM and Node v26.5.0. Two standalone supervisors communicated with one coordinator over loopback. The embedded pool was disabled. The temporary catalogue and media were on a separate local drive. [Raw results and scale events](distributed-results.json) include timestamps for every 50 completions and each worker start and exit.

The editor is still single-user. These are simultaneous submission clients sharing one source, with no browser sessions, distinct accounts, individual uploads, WAN traffic or live Cloudflare services. This test does not establish production capacity for 1,000 independent editors or full-minute clips. Use the [earlier four-export test](CAPACITY.md) for context on longer jobs. Size the hosted service using representative projects, a queue wait target and measurements across multiple machines.

## Follow-up testing

A separate 12-job smoke run during a production build hit encoder allocation errors on three jobs. The worker now treats these errors as retryable, and the affected pool temporarily reduces its load. All 12 jobs passed when rerun separately. The 1,000-job timings above precede this error-handling change and a small publication cleanup change. Avoid competing heavy builds on a render host.

## Repeat

Use the [worker guide](DISTRIBUTED.md) for prerequisites. Run `npm run test:queue` for failure cases, `npm run benchmark:1000 -- --smoke` for 12 clients or `npm run benchmark:1000` for the full run. The [runner](scripts/thousand.mjs) uses disposable disk storage, clears R2 settings for child services and removes its generated files. The full run replaces `distributed-results.json`.
