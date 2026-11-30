// Live smoke checks against the REAL Supabase project via the Worker.
// Usage:
//   SUPABASE_URL=https://<project>.supabase.co \
//   SUPABASE_PUBLISHABLE_KEY=<publishable key> \
//   node scripts/smoke-live.mjs [worker-url]
// The worker-url defaults to http://127.0.0.1:8787 (local `wrangler dev`
// started with the real vars). Only anonymous PUBLIC reads are checked
// (getBootstrap, listPacks, getHome, getPack of the first listed pack).
// When SUPABASE_PUBLISHABLE_KEY is absent the script SKIPS gracefully
// (exit 0, "skipped: missing key") — the full key was never stored anywhere.
// This script never prints or stores any key value.

const WORKER_URL = process.argv[2] ?? "http://127.0.0.1:8787";

const publishableKey = (process.env.SUPABASE_PUBLISHABLE_KEY ?? "").trim();
const supabaseUrl = (process.env.SUPABASE_URL ?? "").trim();

if (!publishableKey || !supabaseUrl) {
  console.log("skipped: missing key (SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY not set in env)");
  process.exit(0);
}

async function call(action, args = {}) {
  const res = await fetch(`${WORKER_URL}/api/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action, args }),
  });
  const body = await res.json().catch(() => null);
  return { status: res.status, body };
}

const checks = [];
function check(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

try {
  const boot = await call("getBootstrap", {});
  check("getBootstrap anonymous", boot.status === 200, `status=${boot.status}`);
  if (boot.status === 200) {
    check("getBootstrap has categories array", Array.isArray(boot.body?.categories));
    check("getBootstrap has settings", typeof boot.body?.settings?.maxStickersPerPack === "number");
  }

  const list = await call("listPacks", {});
  check("listPacks anonymous", list.status === 200, `status=${list.status}`);
  const firstPack = list.body?.packs?.[0];
  if (firstPack) {
    const pack = await call("getPack", { packId: firstPack.id });
    check("getPack first listed pack", pack.status === 200, `status=${pack.status}`);
  } else {
    console.log("INFO  no published packs to check getPack against (empty project)");
  }

  const home = await call("getHome", {});
  check("getHome anonymous", home.status === 200, `status=${home.status}`);
} catch (e) {
  console.log(`FAIL  worker unreachable at ${WORKER_URL}: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
}

const failed = checks.filter((c) => !c.ok).length;
console.log(failed === 0 ? "smoke: all live checks passed" : `smoke: ${failed} check(s) failed`);
process.exit(failed === 0 ? 0 : 1);
