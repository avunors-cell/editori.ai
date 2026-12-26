import { scale } from "./supervisor";
const { CUTROOM_BROKER_URL: url, CUTROOM_WORKER_TOKEN: token } = process.env;
if (!url || !token || token.length < 32)
  throw Error("Configure CUTROOM_BROKER_URL and CUTROOM_WORKER_TOKEN");
const parsed = new URL(url);
if (
  parsed.protocol !== "https:" &&
  !(parsed.protocol === "http:" && parsed.hostname === "127.0.0.1")
)
  throw Error("Use a private HTTPS endpoint or local port forward");
scale(url.replace(/\/$/, ""), token);
