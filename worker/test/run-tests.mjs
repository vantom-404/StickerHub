// Test runner: mock Supabase -> wrangler dev -> node --test -> cleanup.
//
//   npm run test:worker
//
// Starts the mock Supabase server (worker/test/mock-supabase.mjs) on a
// random localhost port, writes a throwaway `.dev.vars` with a DUMMY
// service-role key (test-only, never a real credential; deleted on exit),
// starts `wrangler dev` pointed at the mock, waits for readiness, then
// runs worker/test/actions.test.mjs with WORKER_URL set. Exits with the
// test process's exit code. No production deploy, no live Supabase.

import { spawn } from "node:child_process";
import { writeFile, unlink } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createMockServer } from "./mock-supabase.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
const WORKER_PORT = 8787;
const WORKER_URL = `http://127.0.0.1:${WORKER_PORT}`;
const DEV_VARS = path.join(ROOT, ".dev.vars");

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForWorker(timeoutMs = 180_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${WORKER_URL}/api`);
      if (res.ok) return true;
    } catch {
      // not up yet
    }
    await sleep(500);
  }
  return false;
}

const mock = createMockServer();
const { port: mockPort, url: mockUrl } = await mock.listen();
console.log(`[test] mock Supabase at ${mockUrl}`);

await writeFile(DEV_VARS, "SUPABASE_SERVICE_ROLE_KEY=test-service-role-key\n", "utf8");

const wrangler = spawn(
  path.join(ROOT, "node_modules/.bin/wrangler"),
  [
    "dev",
    "--port", String(WORKER_PORT),
    "--var", `SUPABASE_URL:${mockUrl}`,
    "--var", "SUPABASE_PUBLISHABLE_KEY:test-publishable-key",
  ],
  { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] },
);
let wranglerLog = "";
wrangler.stdout.on("data", (d) => { wranglerLog += d.toString(); });
wrangler.stderr.on("data", (d) => { wranglerLog += d.toString(); });

let exitCode = 1;
try {
  const ready = await waitForWorker();
  if (!ready) {
    console.error("[test] wrangler dev did not become ready in time");
    console.error(wranglerLog.slice(-4000));
    exitCode = 1;
  } else {
    console.log(`[test] worker ready at ${WORKER_URL}`);
    const tests = spawn(
      process.execPath,
      ["--test", "worker/test/actions.test.mjs"],
      { cwd: ROOT, stdio: "inherit", env: { ...process.env, WORKER_URL } },
    );
    exitCode = await new Promise((resolve) => tests.on("exit", (code) => resolve(code ?? 1)));
  }
} finally {
  wrangler.kill("SIGTERM");
  await mock.close();
  await unlink(DEV_VARS).catch(() => {});
}
process.exit(exitCode);
