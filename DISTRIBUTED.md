# Distributed rendering

## What runs where

One Cutroom media service owns the catalogue and accepts jobs. A separate private HTTP listener in that process hands out work. Each trusted host runs a supervisor. It polls demand, starts local Node worker processes, and lets them exit after the idle interval. Each process runs one native FFmpeg render at a time. The coordinator enforces the shared ceiling even when hosts poll simultaneously. Several hosts can start spare processes on the same burst, but only a successful claim authorizes work. Idle spare processes exit. When FFmpeg reports an allocation failure, the affected supervisor drains its workers, pauses for five seconds, then allows one worker for 30 seconds before returning to its configured maximum. Other hosts can take retried jobs.

The local configuration starts an embedded supervisor and creates a temporary broker port and secret. Run `npm run dev` or start a compiled editor with `npm run start`. This requires no external queue service.

## Add separate worker hosts

1. On the coordinator, edit the ignored `.env.media` using [.env.example](.env.example). Set `CUTROOM_BROKER_PORT=4320` and `CUTROOM_WORKER_TOKEN` to a unique random secret of at least 32 characters. Store that secret in a private configuration or secret manager. Use `CUTROOM_REMOTE_ONLY=1` to disable the embedded supervisor. Leave it unset for a mixed local and remote pool.
2. Set the desired global concurrency. For example, set `CUTROOM_CONCURRENCY=4` and start two hosts with `CUTROOM_NODE_LIMIT=2` each. Restart the coordinator. It binds the broker only on loopback. The editor API on 4319 stays private and separate.
3. On each trusted host use the same checkout, Node 24 or newer, `npm ci`, and compatible FFmpeg and FFprobe installations. Copy [.env.workers.example](.env.workers.example) to `.env.workers`. Supply the same token and a broker URL. Use an authenticated private port forward to the coordinator's loopback listener or a private HTTPS reverse proxy with streaming and sufficient upload limits. A same-machine supervisor can use `http://127.0.0.1:4320` directly. Never expose either local API publicly.
4. Run `npm run workers` on each worker host. No SQLite mount, shared disk or bucket credentials are needed there. Use a process supervisor to restart the coordinator and host supervisors after a crash. Rotate the token on every host together. A host with the token is trusted to obtain source media and submit outputs.
5. Call `GET /demand` on the broker with the worker bearer credential to inspect outstanding work, running leases and worker IDs. Set `CUTROOM_POOL_LOG=1` to log process counts. The editor uses `POST /v1/exports` and can read a single job via `GET /v1/exports/{id}`. Poll individual jobs for load clients. The current editor still fetches its shared local library.

## Configuration

| Variable | Default | Purpose |
| --- | ---: | --- |
| CUTROOM_CONCURRENCY | 2 | Global running leases plus local ingest tasks, 1–64 |
| CUTROOM_QUEUE_LIMIT | 1000 | Running and queued exports combined, 1–10,000 |
| CUTROOM_NODE_LIMIT | 4 | Per-host maximum child processes, 1–64 |
| CUTROOM_WORKER_MIB | 384 | Estimated memory per worker process, including one simple 1080p encode |
| CUTROOM_RESERVE_MIB | 160 | Extra memory kept available for the system |
| CUTROOM_IDLE_MS | 4000 | Worker idle time before exit, 1000–300000 ms |
| CUTROOM_LEASE_MS | 30000 | Maximum missed heartbeat interval, 2000–300000 ms |

Processing capacity depends on CPU, encoder settings, media and free space. Size the worker temporary directory for one copy of every distinct source and the encoded output per active job. The coordinator stages each incoming result and stores completed files locally or in R2. Local disk usage grows until exports are removed. Workers clean up on normal completion, failure and cancellation. A hard host termination may leave temporary files.

### Memory backpressure

Run one supervisor per host. Each supervisor samples available memory before each fork. On Windows this uses the smaller of available RAM and the [Windows commit allowance](https://learn.microsoft.com/en-us/windows/win32/api/sysinfoapi/ns-sysinfoapi-memorystatusex). The local supervisor and media intake share one budget. A proxy or thumbnail task reserves 256 MiB. The supervisor charges a worker's entire estimate until exit, even during startup, so sibling forks cannot all claim the same free memory. This is conservative once buffers are allocated. Separate supervisor processes do not share reservations.

With the defaults, an idle host needs at least 544 MiB available for one cold worker and 1,696 MiB to launch four together. A warm worker checks for 416 MiB before taking another lease. Low memory leaves work queued without using a retry. Imports recheck after one second and the supervisor polls every 250 ms. Use `CUTROOM_POOL_LOG=1` to inspect `memory-wait` and available MiB. If the queue remains paused, free memory or add a worker host. On Windows check the system drive and page file as well as RAM.

The estimates are admission checks, not process memory caps. Increase the worker estimate for multi-clip edits, large still images or a busy host. Different hosts may use different settings. FFmpeg uses one decoding thread per input, bounded filter threads and a four-frame x264 rate-control lookahead. This can change compressed bytes and encoding speed. Resolution, frame rate and the MP4 CRF target remain unchanged.

## Failure handling

The coordinator stores the job before acknowledging it. Matching repeated job IDs return the existing job. A different edit with the same ID returns 409. If full, the coordinator returns 429. Retry with the original job ID. Jobs are selected oldest eligible first. The server records each attempt before issuing an unguessable lease. Workers refresh leases while rendering and transferring output. Loss of the lease stops work. A missed heartbeat, explicit transient failure or interrupted coordinator causes a retry with bounded backoff, up to three attempts. Invalid media fails directly. Terminal failures remain visible in Exports.

Local originals stream through the broker. R2 workers receive time-limited signed reads. Workers verify source hashes and render from an isolated working directory. Output travels back through the broker for length and checksum verification. Each attempt has a unique storage key. Only a current lease can mark that key ready. Cancellation revokes the lease. Recovery requeues interrupted work and attempts cleanup of partial results. A failed cleanup can leave orphaned objects. The delivery guarantee is at least once with one selected result, so an interrupted job can consume compute twice.

## Deployment boundary

This implementation scales processes on provisioned machines. It does not provision virtual machines, Cloudflare Containers or managed Queues. One SQLite coordinator is a single point of availability. Its local state must survive restarts. Do not run two coordinators on the same catalogue. For the hosted product, add project authorization, per-user quotas, fair scheduling and a replicated coordinator before opening access to unrelated customers. The [architecture plan](ARCHITECTURE.md) describes the longer-term Cloudflare target.
