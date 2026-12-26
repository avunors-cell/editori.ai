// Loaded only inside the isolated fault test's worker pool. Simulate one
// encoder allocation failure without exhausting the developer's machine.
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { existsSync, writeFileSync } from "node:fs";

const marker = process.env.EDITORI_TEST_MARKER;
// Hold just the test supervisor below its admission threshold. The harness
// releases it after observing an unclaimed queued export.
if (marker && !process.env.EDITORI_WORKER_ID) {
  const available = process.availableMemory.bind(process);
  process.availableMemory = () =>
    existsSync(marker + ".released") ? available() : 0;
}
if (marker && process.env.EDITORI_WORKER_ID) {
  const spawn = childProcess.spawn;
  childProcess.spawn = (command, args, opts) => {
    if (args?.includes("-filter_complex")) {
      try {
        writeFileSync(marker, "simulated", { flag: "wx" });
        return spawn(
          process.execPath,
          [
            "-e",
            "console.error('x264 [error]: malloc of size 3325760 failed'); process.exitCode=1",
          ],
          { ...opts, env: { ...process.env, NODE_OPTIONS: "" } },
        );
      } catch (e) {
        if (e.code !== "EEXIST") throw e;
      }
    }
    return spawn(command, args, opts);
  };
  syncBuiltinESMExports();
}
