import { memoryFailure } from "../server/media.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
export async function testFailures({
  source,
  request,
  api,
  brokerURL,
  secret,
}) {
  assert(memoryFailure("x264 [error]: malloc of size 3325760 failed"));
  assert(memoryFailure("Cannot allocate memory"));
  assert(!memoryFailure("Invalid data found when processing input"));
  const edit = {
    ratio: "16:9",
    size: 720,
    format: "mp4",
    clips: [
      { asset: source, start: 0, frames: 30, fit: "contain", mute: false },
    ],
  };
  const submit = (id = randomUUID()) => request("/exports", { id, edit });
  const broker = (path, token, method = "POST") =>
    fetch(brokerURL + path, {
      method,
      headers: {
        Authorization: "Bearer " + secret,
        "X-Worker": "faults",
        ...(token ? { "X-Lease": token } : {}),
      },
    });
  const claim = async () => {
    const t = Date.now();
    for (;;) {
      const r = await broker("/claim");
      if (r.status === 200) return r.json();
      assert.equal(r.status, 204);
      assert(Date.now() - t < 9000, "lease not released");
      await sleep(100);
    }
  };
  const first = await submit();
  assert.equal((await submit(first.id)).id, first.id);
  const a = await claim();
  assert.equal(first.id, a.job.id);
  assert.equal((await broker("/claim")).status, 204);
  assert.equal(
    (await broker("/" + first.id + "/heartbeat", "bad")).status,
    409,
  );
  assert.equal(
    (await broker("/" + first.id + "/heartbeat", a.token)).status,
    204,
  );
  const b = await claim(); // Simulate loss of the first worker without a failure callback.
  assert.equal(b.job.id, first.id);
  assert.equal(b.job.attempts, 2);
  assert.notEqual(b.token, a.token);
  assert.equal(
    (await broker("/" + first.id + "/result", a.token, "PUT")).status,
    409,
  );
  assert.equal((await broker("/" + first.id + "/fail", a.token)).status, 409);
  assert.equal(
    (await broker("/" + first.id + "/heartbeat", b.token)).status,
    204,
  );
  assert.equal((await broker("/" + first.id + "/fail", b.token)).status, 204);
  const c = await claim();
  assert.equal(c.job.attempts, 3);
  assert.equal((await broker("/" + first.id + "/fail", c.token)).status, 204);
  assert.equal((await request("/exports/" + first.id)).state, "failed");
  assert.equal((await broker("/claim")).status, 204);
  assert.equal((await request("/library")).usage.mp4, 0);
  console.log(
    "passed lease expiry, stale result rejection and terminal retry limit",
  );
  const batch = await Promise.all(Array.from({ length: 4 }, () => submit()));
  const full = await fetch(api + "/exports", {
    method: "POST",
    headers: { "X-Editori": "1", "Content-Type": "application/json" },
    body: JSON.stringify({ id: randomUUID(), edit }),
  });
  assert.equal(full.status, 429);
  const claimants = await Promise.all(
    Array.from({ length: 12 }, () => broker("/claim")),
  );
  const assigned = await Promise.all(
    claimants.filter((r) => r.status === 200).map((r) => r.json()),
  );
  assert.equal(assigned.length, 4);
  assert.equal(new Set(assigned.map((t) => t.job.id)).size, 4);
  for (const job of batch) await request("/exports/" + job.id + "/cancel", {});
  for (const t of assigned)
    assert.equal(
      (await broker("/" + t.job.id + "/heartbeat", t.token)).status,
      409,
    );
  assert.equal((await broker("/claim")).status, 204);
  console.log(
    "passed bounded admission, concurrent claims, cancellation and lease revocation",
  );
}
