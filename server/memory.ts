import { createRequire } from "node:module";

const MiB = 1024 ** 2;
function windowsCommitReader() {
  if (process.platform !== "win32") return () => Infinity;
  // MEMORYSTATUSEX. Free RAM alone misses exhaustion of the system commit limit.
  const koffi: typeof import("koffi") = createRequire(import.meta.url)("koffi");
  const status = koffi
    .load("kernel32.dll")
    .func("int __stdcall GlobalMemoryStatusEx(void *status)");
  const buffer = Buffer.alloc(64);
  buffer.writeUInt32LE(buffer.length);
  return () => {
    if (!status(buffer)) throw Error("Windows memory query failed");
    return Number(buffer.readBigUInt64LE(32)); // ullAvailPageFile
  };
}
const availableCommit = windowsCommitReader();
export function availableMiB() {
  return Math.floor(
    Math.min(process.availableMemory(), availableCommit()) / MiB,
  );
}
function setting(key: string, fallback: number) {
  const value = Number(process.env[key] ?? fallback);
  if (!Number.isSafeInteger(value) || value < 64 || value > 1048576)
    throw Error("Invalid " + key);
  return value;
}
export const workerMiB = setting("CUTROOM_WORKER_MIB", 384);
const reserveMiB = setting("CUTROOM_RESERVE_MIB", 160);
export const ingestMiB = 256;

// Charge the entire slot before forking. New children have not yet allocated
// their buffers, so sampling free memory alone can admit an entire burst.
export class MemoryBudget {
  private held = 0;
  constructor(
    private read = availableMiB,
    private reserve = reserveMiB,
  ) {}
  acquire(cost: number) {
    if (this.read() < this.reserve + this.held + cost) return;
    this.held += cost;
    let released = false;
    return () => {
      if (!released) this.held -= cost;
      released = true;
    };
  }
}
export const budget = new MemoryBudget();
// A warm worker has already paid for Node startup. Check again before
// claiming so a memory dip leaves the export queued without using an attempt.
export const canClaim = () =>
  availableMiB() >= reserveMiB + Math.max(128, workerMiB - 128);
