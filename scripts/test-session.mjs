import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
export function testSession(api) {
  const direct = globalThis.fetch;
  let cookie;
  globalThis.fetch = (url, options = {}) => {
    if (typeof url !== "string" || !url.startsWith(api + "/") || !cookie)
      return direct(url, options);
    const headers = new Headers(options.headers);
    if (!headers.has("cookie")) headers.set("cookie", cookie);
    return direct(url, { ...options, headers });
  };
  return async () => {
    if (cookie) return;
    const res = await direct(api + "/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json", "x-cutroom": "1" },
      body: JSON.stringify({
        name: "suite-" + randomUUID().slice(0, 10),
        password: randomUUID(),
      }),
    });
    assert.equal(res.status, 200);
    cookie = res.headers.get("set-cookie").split(";")[0];
  };
}
