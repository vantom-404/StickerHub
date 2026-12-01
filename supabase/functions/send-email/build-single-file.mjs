// Assembles dist-single-file/index.ts — one self-contained file that can be
// pasted into the Supabase dashboard Edge Functions editor.
// Run from this directory:  node build-single-file.mjs
// It inlines ./lib.ts and ./template.ts into ./index.ts and rewrites the
// bare imports to pinned esm.sh URLs. Re-run after any source change.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));

function stripExport(src) {
  return src
    .split("\n")
    .map((line) => line.replace(/^export (default )?/, ""))
    .join("\n");
}

const index = readFileSync(join(dir, "index.ts"), "utf8");
const lib = readFileSync(join(dir, "lib.ts"), "utf8");
const template = readFileSync(join(dir, "template.ts"), "utf8");

let out = index;

// Inline lib.ts (drop its header comment block, keep the code).
const libBody = stripExport(
  lib.replace(/^\/\/ lib\.ts[\s\S]*?\n\n/, ""),
);
out = out.replace(
  /import \{[^}]*\} from "\.\/lib\.ts";/,
  `// ---- inlined from lib.ts ----\n${libBody}\n// ---- end of lib.ts ----`,
);

// Inline template.ts.
const templateBody = stripExport(template);
out = out.replace(
  /import \{ CONFIRM_SIGNUP_TEMPLATE \} from "\.\/template\.ts";/,
  `// ---- inlined from template.ts (generated) ----\n${templateBody}\n// ---- end of template.ts ----`,
);

// Bare imports -> pinned esm.sh URLs.
out = out.replace(
  /import \{ Webhook \} from "standardwebhooks";/,
  `import { Webhook } from "https://esm.sh/standardwebhooks@1.0.0";`,
);
out = out.replace(
  /import nodemailer from "nodemailer";/,
  `import nodemailer from "https://esm.sh/nodemailer@6.9.14";`,
);

// Sanity checks: no relative imports or bare specifiers left.
if (/\.\/lib\.ts|\.\/template\.ts/.test(out)) {
  throw new Error("Relative imports remain in the assembled file");
}
if (/\bfrom "(nodemailer|standardwebhooks)"/.test(out)) {
  throw new Error("Bare specifiers remain in the assembled file");
}
if (!out.includes("{{ .Email }}") && !out.includes("{{ .ConfirmationURL }}")) {
  // Placeholders live inside the inlined template string (JSON-escaped),
  // so check for the escaped form instead.
  if (!out.includes('{{ .Email }}') && !out.includes('{{ .ConfirmationURL }}')) {
    throw new Error("Template placeholders missing from the assembled file");
  }
}

const outDir = join(dir, "dist-single-file");
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "index.ts"), out, "utf8");
console.log(`dist-single-file/index.ts written (${out.length} chars)`);
