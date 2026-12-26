# Full-minute export benchmark with separate accounts

## Memory-aware local run

On 26 December 2026 the four accounts submitted different 60-second trims of the same 41,333,690-byte 1080p test input with audio. The queue allowed four workers. With 769 MiB of available memory at submission, the supervisor started one worker and added a second after about 14 seconds. **All four outputs passed on their first attempts.** The observed peak was two simultaneous renders. The first finished after 54.395 seconds. The batch took 129.909 seconds, or 1.85 exports per minute for this burst.

| Account | Attempts | Queued | Rendering and transfer | Ready after burst |
| --- | ---: | ---: | ---: | ---: |
| 1 | 1 | 1.162 s | 53.211 s | 54.395 s |
| 2 | 1 | 15.002 s | 54.955 s | 69.986 s |
| 3 | 1 | 54.402 s | 60.942 s | 115.378 s |
| 4 | 1 | 69.987 s | 59.883 s | 129.909 s |

This run took 25.239 seconds longer than the earlier run. Retries fell from three to zero. The four FFmpeg encode processes showed sampled peak Windows paged memory of roughly 263–267 MiB each, excluding Node, intake and the benchmark driver. Memory pressure and concurrent background activity varied between runs. This is a single-host reliability check with adaptive concurrency, not a fixed-concurrency speed comparison. The smaller x264 lookahead changes the compressed output. Verification checks integrity and stream properties, not perceptual quality. See [current measurements](minute-workspaces.json) and [memory settings](DISTRIBUTED.md#memory-backpressure).

## Earlier local run

On 26 December 2026 four accounts independently uploaded the same 41.33 MB synthetic 1080p motion test with audio. Each submitted a different 60-second trim at the same time. **All four exports passed in 104.67 seconds** from submission to last result ready. This equals 2.29 exports per minute for this single batch on one AMD Ryzen 7 170 computer. It is not a cloud or sustained throughput measurement.

| Account | Attempts | Time until successful attempt | Successful attempt | Ready after burst |
| --- | ---: | ---: | ---: | ---: |
| 1 | 2 | 44.005 s | 60.650 s | 104.670 s |
| 2 | 2 | 44.013 s | 60.626 s | 104.661 s |
| 3 | 2 | 44.013 s | 60.589 s | 104.627 s |
| 4 | 1 | 0.803 s | 61.724 s | 62.558 s |

Three initial encoder attempts ran out of memory. The pool backed off and retried those jobs. All three recovered. The pre-attempt column includes time spent on earlier attempts. The four accounts each consumed exactly one export. The editor keeps a lower default of two global slots.

Both benchmarks exclude registration, uploads, proxy generation and download validation from the timed interval. They use a four-worker ceiling, a local coordinator, disk storage, isolated original objects and CPU encoding. Each result passed a full decode, SHA-256 comparison, H.264 1920 × 1080 and 1,800-frame checks and AAC duration validation. See [original measurements](minute-before-memory.json). The [previous 1,000-request test](LOAD-TEST.md) used one-second clips and a shared source. Do not extrapolate that rate to 60-second videos.

## Lowest-cost two-host setup

Keep the test coordinator on your computer. Use two Linux VMs in the same cloud region with distinct hostnames, one worker per VM, no managed database, GPU or bucket. The test uploads four independent source copies and returns four encoded files across the tunnels. Expect roughly 165 MB sent and 200 MB received on the coordinator for this fixture, plus protocol overhead. Your connection affects the result.

* **Free if available** — Use two Always Free eligible Oracle Cloud `VM.Standard.A1.Flex` Arm instances in the home region, each with 1 OCPU, 6 GB RAM and a 50 GB boot disk. Confirm unused allowances and the Always Free label when creating them. Capacity can run out. See [Oracle's limits](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm).
* **Paid fallback** — Two [DigitalOcean Basic Droplets](https://www.digitalocean.com/pricing/droplets) with 2 vCPUs and 2 GiB each cost $0.02679/hour per machine at the checked rate. A 20-minute lifetime for each hits the $0.01 minimum twice, about $0.02 total compute. One hour each costs about $0.054 total. Include setup time in the lifetime. Taxes, optional extras and transfer overages are excluded. [Destroy both Droplets to stop billing](https://docs.digitalocean.com/products/droplets/details/pricing/).

## Repeat on different machines

Run `npm run benchmark:minute` for the local version. It replaces `minute-workspaces.json`. Reserve at least 2 GB of scratch space and avoid competing workloads.

The external benchmark requires dedicated worker machines with distinct hostnames. A local-only run cannot pass the external check. The runner uses disk-backed temporary test accounts and a separate coordinator, with no real user files. It measures network transfer to and from the render machines as part of the attempt.

1. Use the same code, Node and FFmpeg versions on the coordinator and at least two authorized cloud machines. Use `npm ci` in each checkout.
2. On the coordinator create an ignored `.env.benchmark` with a dedicated `EDITORI_BROKER_PORT` and a new high-entropy `EDITORI_WORKER_TOKEN` of at least 32 characters. Do not reuse the production secret or port.
3. If the benchmark port is 4320, run the following in two separate terminals on the coordinator, replacing the aliases with your SSH destinations. Verify host keys and leave the tunnels open. Each loopback port belongs to its own VM.

   ```sh
   ssh -NT -o ExitOnForwardFailure=yes -R 127.0.0.1:4320:127.0.0.1:4320 worker-a
   ssh -NT -o ExitOnForwardFailure=yes -R 127.0.0.1:4320:127.0.0.1:4320 worker-b
   ```

   On each machine use the [worker guide](DISTRIBUTED.md) to configure an ignored `.env.workers` file with `EDITORI_BROKER_URL=http://127.0.0.1:4320`, the same dedicated test token and `EDITORI_NODE_LIMIT=1`. Start `npm run workers` on both. They retry until the test coordinator starts. Do not open the broker port publicly.
4. Run `npm run benchmark:cloud` on the coordinator. It disables the embedded pool. It checks that completed jobs came from at least two distinct external hostname fingerprints before saving `minute-external.json`. Fingerprints are operational checks, not cloud identity attestation. Confirm the machines in your provider console.
5. Stop the test supervisors and private tunnels after the run. The temporary catalogue and local fixtures are removed automatically.
