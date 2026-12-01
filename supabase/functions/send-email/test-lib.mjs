// Local tests for lib.ts (pure logic). Run:
//   cd supabase/functions/send-email
//   node --input-type=module -e "import('./test-lib.mjs')"
// (lib is bundled first by the command in README.md; this file imports the
//  bundle from /tmp/send-email-test/lib.mjs and the real template HTML.)
import { readFileSync } from "node:fs";
import {
  buildConfirmationUrl,
  escapeHtml,
  getEmailContent,
  renderSignupEmail,
  SUBJECTS,
} from "/tmp/send-email-test/lib.mjs";

let passed = 0;
let failed = 0;
function check(name, cond, extra = "") {
  if (cond) { passed++; console.log(`  ok  ${name}`); }
  else { failed++; console.log(`  FAIL ${name} ${extra}`); }
}

const BASE = "https://gaecvgfuiacnzdoxthgw.supabase.co";
const TOKEN_HASH = "abc123TOKENHASHxyz789";
const REDIRECT = "https://hub.stikora.workers.dev/";

console.log("== buildConfirmationUrl ==");
const url = buildConfirmationUrl(BASE, TOKEN_HASH, "signup", REDIRECT);
check(
  "exact signup URL format",
  url === `${BASE}/auth/v1/verify?token=${TOKEN_HASH}&type=signup&redirect_to=${encodeURIComponent(REDIRECT)}`,
  `\n    got: ${url}`,
);
check(
  "trailing slash on base is stripped",
  buildConfirmationUrl(BASE + "/", TOKEN_HASH, "signup").endsWith("?token=" + TOKEN_HASH + "&type=signup"),
);
check(
  "no redirect_to when omitted",
  buildConfirmationUrl(BASE, TOKEN_HASH, "recovery") === `${BASE}/auth/v1/verify?token=${TOKEN_HASH}&type=recovery`,
);

console.log("== renderSignupEmail (real template) ==");
const rawTemplate = readFileSync(
  "/home/hatch/workspace/stickerhub-email-template/confirm-signup.html",
  "utf8",
);
const template = rawTemplate.slice(rawTemplate.indexOf("<!DOCTYPE"));
const rendered = renderSignupEmail("test.user+1@example.com", url, template);
check("no {{ . placeholders remain", !rendered.includes("{{ ."));
check("email present", rendered.includes("test.user+1@example.com"));
check("confirmation URL present (HTML-escaped)", rendered.includes("auth/v1/verify?token=" + TOKEN_HASH));
check("ampersands escaped in href", rendered.includes("&amp;type=signup"));

console.log("== escapeHtml ==");
check(
  "escapes markup in email",
  escapeHtml('a<b>"c"@x.com') === "a&lt;b&gt;&quot;c&quot;@x.com",
);
check(
  "malicious email is neutralised in template",
  renderSignupEmail('"><script>alert(1)</script>@x.com', url, template).includes("&lt;script&gt;"),
);

console.log("== getEmailContent ==");
function payloadFor(action, extra = {}) {
  return {
    user: { email: "user@example.com", id: "00000000-0000-0000-0000-000000000000" },
    email_data: {
      token: "123456",
      token_hash: TOKEN_HASH,
      redirect_to: REDIRECT,
      email_action_type: action,
      site_url: BASE,
      ...extra,
    },
  };
}
const signup = getEmailContent(payloadFor("signup"), url, template);
check("signup subject is exact", signup?.subject === "أكّد بريدك الإلكتروني — StickerHub");
check("signup html has no placeholders", signup && !signup.html.includes("{{ ."));
check("signup text contains URL", signup?.text.includes(url));

const recovery = getEmailContent(payloadFor("recovery"), url, template);
check("recovery subject", recovery?.subject === "إعادة تعيين كلمة المرور — StickerHub");
check("recovery html has reset heading", recovery?.html.includes("إعادة تعيين كلمة المرور"));
check("recovery html has link", recovery?.html.includes("auth/v1/verify?token="));

const magic = getEmailContent(payloadFor("magiclink"), url, template);
check("magiclink includes 6-digit code", magic?.html.includes("123456") === true);
check("magiclink subject", magic?.subject === "رابط تسجيل الدخول — StickerHub");

const invite = getEmailContent(payloadFor("invite"), url, template);
check("invite subject", invite?.subject === "تمت دعوتك إلى StickerHub");

const emailChange = getEmailContent(payloadFor("email_change"), url, template);
check("email_change subject", emailChange?.subject === "أكّد بريدك الإلكتروني الجديد — StickerHub");

const reauth = getEmailContent(payloadFor("reauthentication"), "", template);
check("reauthentication is code-only", reauth?.html.includes("123456") === true && !reauth.html.includes("auth/v1/verify"));
check("reauthentication subject", reauth?.subject === "رمز التحقق — StickerHub");

const notif = getEmailContent(payloadFor("password_changed_notification"), "", template);
check("password_changed notification sent", notif?.subject === "تم تغيير كلمة المرور — StickerHub");

check("unknown action type -> null (skip, no retry)", getEmailContent(payloadFor("some_future_type"), url, template) === null);
check("signup with no token_hash -> null (no empty link sent)", getEmailContent(payloadFor("signup"), "", template) === null);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
