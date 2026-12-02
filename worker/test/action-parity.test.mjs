// API action parity test (M-9) — read-only: asserts the client action-name
// list (client/src/api.ts `ActionDefs`) equals the server action list
// (worker/src/actions.ts `actions` object, keyed by ActionName), and fails
// (exit 1) if they differ. worker/src/shapes.ts `requestSchemas` is checked
// too, but only as a WARNING: the schemas land ahead of the handlers while
// another slice wires a new action (e.g. v22 H-10 uploadAvatar/uploadPackZip).
// Run: node worker/test/action-parity.test.mjs   (exit 1 on any mismatch)

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

function read(rel) {
  return readFileSync(join(root, rel), "utf8");
}

function keysInBlock(src, startRe, endRe) {
  const start = src.search(startRe);
  if (start < 0) throw new Error(`block not found: ${startRe}`);
  const rest = src.slice(start);
  const end = rest.search(endRe);
  if (end < 0) throw new Error(`block end not found: ${endRe}`);
  const block = rest.slice(0, end);
  return [...new Set([...block.matchAll(/^\s{2}(\w+)\s*:/gm)].map((m) => m[1]))].sort();
}

// Client: `export interface ActionDefs { getBootstrap: { ... }; ... }`
const clientSrc = read("client/src/api.ts");
const client = keysInBlock(clientSrc, /export interface ActionDefs \{/, /\n\}/);

// Server: `export const actions: Record<ActionName, Handler> = { getBootstrap: handler(...), ... }`
const serverSrc = read("worker/src/actions.ts");
const server = [...new Set([...serverSrc.matchAll(/^\s{2}(\w+):\s*handler\(/gm)].map((m) => m[1]))].sort();

// Runtime gate: `export const requestSchemas = { getBootstrap: ..., ... }`
const shapesSrc = read("worker/src/shapes.ts");
const schemas = keysInBlock(shapesSrc, /export const requestSchemas = \{/, /\n\} as const;/);

const diff = (a, b) => a.filter((x) => !b.includes(x));

let failed = false;
for (const [name, a, b] of [["client ActionDefs vs server actions", client, server]]) {
  const onlyA = diff(a, b);
  const onlyB = diff(b, a);
  if (onlyA.length || onlyB.length) {
    failed = true;
    console.error(`MISMATCH ${name}: only in first: ${onlyA.join(", ") || "—"}; only in second: ${onlyB.join(", ") || "—"}`);
  } else {
    console.log(`OK ${name}: ${a.length} actions`);
  }
}
console.log(`client=${client.length} server=${server.length} requestSchemas=${schemas.length}`);
// Warning only: schemas may run ahead of the handlers while a new action
// is being wired by another slice.
for (const [name, a, b] of [
  ["client ActionDefs vs requestSchemas", client, schemas],
  ["server actions vs requestSchemas", server, schemas],
]) {
  const onlyA = diff(a, b);
  const onlyB = diff(b, a);
  if (onlyA.length || onlyB.length) {
    console.warn(`WARN ${name}: only in first: ${onlyA.join(", ") || "—"}; only in second: ${onlyB.join(", ") || "—"}`);
  } else {
    console.log(`OK ${name}: ${a.length} actions`);
  }
}
if (failed) {
  console.error("FAIL: action lists differ — update api.ts ActionDefs and worker/src/actions.ts together.");
  process.exit(1);
}
console.log("PASS: client/server action parity");
