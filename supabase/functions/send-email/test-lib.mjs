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
  renderCodeEmail,
  renderLinkEmail,
  renderNotificationEmail,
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
check("magiclink shows no raw token", magic?.html.includes("123456") === false);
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

console.log("== redesign: shared responsive design system ==");
function designChecks(name, html) {
  check(`${name}: viewport meta`, html.includes('name="viewport" content="width=device-width, initial-scale=1"'));
  check(`${name}: fluid card max-width 600px`, html.includes("max-width:600px"));
  check(`${name}: mobile media query`, html.includes("@media only screen and (max-width: 600px)"));
  check(`${name}: no fixed 560px table`, !html.includes('width="560"'));
  check(`${name}: RTL dir`, html.includes('dir="rtl"'));
  check(`${name}: no {{ . placeholders`, !html.includes("{{ ."));
  check(`${name}: hidden preheader`, html.includes("mso-hide:all"));
  check(`${name}: footer site link`, html.includes("hub.stikora.workers.dev"));
  check(`${name}: brand header`, html.includes("ملصقات واتساب بتصميمك أنت"));
  check(`${name}: Hub badge white on green`, html.includes("Sticker<span") && html.includes(">Hub</span>") && html.includes("background-color:#25D366;color:#FFFFFF"));
  check(`${name}: logo LTR (Sticker then Hub)`, html.includes('<td dir="ltr" style="font-size:28px'));
  check(`${name}: footer site line LTR`, html.includes('<span dir="ltr">StickerHub — '));
  check(`${name}: heading (h1) 19px`, html.includes("font-size:19px"));
  check(`${name}: body (h2) 13px`, html.includes("font-size:13px"));
  check(`${name}: mobile heading 18px`, html.includes(".email-heading { font-size: 18px !important; }"));
  check(`${name}: no old big heading 22px`, !html.includes("font-size:22px"));
  check(`${name}: no old big button padding`, !html.includes("padding:16px 44px"));
  const hm = html.match(/class="email-heading" style="[^"]*font-size:(\d+)px/);
  const bm = html.match(/padding-top:16px;font-size:(\d+)px/);
  check(`${name}: heading larger than body (h1 > h2)`, !!hm && !!bm && Number(hm[1]) > Number(bm[1]), `heading=${hm && hm[1]} body=${bm && bm[1]}`);
}
const LINK_TYPES = ["invite", "magiclink", "email", "recovery", "email_change"];
for (const t of LINK_TYPES) {
  const c = getEmailContent(payloadFor(t), url, template);
  designChecks(`link:${t}`, c.html);
  check(`link:${t} button is full-width class`, c.html.includes('class="email-button"'));
  check(`link:${t} button compact (10px 28px)`, c.html.includes("padding:10px 28px"));
  check(`link:${t} button font 14px`, c.html.includes('class="email-button"') && c.html.includes("font-size:14px"));
  check(`link:${t} fallback link row`, c.html.includes("لو الزر ما اشتغلش"));
  check(`link:${t} token only in button href (once)`, c.html.split(TOKEN_HASH).length === 2);
  check(`link:${t} safety line kept`, c.html.includes("إذا لم تكن أنت من طلب ذلك"));
  check(`link:${t} text has URL + account`, c.text.includes(url) && c.text.includes("user@example.com"));
}
const reauthHtml = getEmailContent(payloadFor("reauthentication"), "", template);
designChecks("code:reauthentication", reauthHtml.html);
check("code: no token hash", !reauthHtml.html.includes(TOKEN_HASH));
check("code: boxed code (border)", reauthHtml.html.includes("border:1px solid #26314A"));
check("code: text has code", reauthHtml.text.includes("123456"));
const NOTIF_TYPES = [
  "password_changed_notification",
  "email_changed_notification",
  "phone_changed_notification",
  "identity_linked_notification",
  "identity_unlinked_notification",
  "mfa_factor_enrolled_notification",
  "mfa_factor_unenrolled_notification",
];
for (const t of NOTIF_TYPES) {
  const c = getEmailContent(payloadFor(t), "", template);
  designChecks(`notif:${t}`, c.html);
  check(`notif:${t} security heading`, c.html.includes("تنبيه أمني"));
  check(`notif:${t} no token hash`, !c.html.includes(TOKEN_HASH));
  check(`notif:${t} safety line kept`, c.html.includes("إذا لم تكن أنت من قام بذلك"));
  check(`notif:${t} text has line + account`, c.text.includes("user@example.com"));
}
const signupNew = getEmailContent(payloadFor("signup"), url, template);
designChecks("signup", signupNew.html);
check("signup button is full-width class", signupNew.html.includes('class="email-button"'));
check("signup button compact (10px 28px)", signupNew.html.includes("padding:10px 28px"));
check("signup button font 14px", signupNew.html.includes("font-size:14px"));
check("signup: token only in button href (once)", signupNew.html.split(TOKEN_HASH).length === 2);
check("signup safety line kept", signupNew.html.includes("إذا لم تكن أنت من أنشأ هذا الحساب"));
check("signup text has URL", signupNew.text.includes(url));

console.log("== redesign: generated template.ts matches the source ==");
const generatedSrc = readFileSync("./template.ts", "utf8");
const genJson = generatedSrc.replace(/^\/\/[^\n]*\n/gm, "").replace(/export const CONFIRM_SIGNUP_TEMPLATE = /, "").replace(/;\s*$/, "").trim();
const generatedTemplate = JSON.parse(genJson);
check("generated template has viewport meta", generatedTemplate.includes('name="viewport"'));
check("generated template has fluid card", generatedTemplate.includes("max-width:600px"));
check("generated template keeps placeholders", generatedTemplate.includes("{{ .Email }}") && generatedTemplate.includes("{{ .ConfirmationURL }}"));
const renderedFromGenerated = renderSignupEmail("test.user+1@example.com", url, generatedTemplate);
check("rendered from generated: no placeholders", !renderedFromGenerated.includes("{{ ."));
check("rendered from generated: email + URL present", renderedFromGenerated.includes("test.user+1@example.com") && renderedFromGenerated.includes("auth/v1/verify?token="));

console.log("== redesign: escaping in the new shell ==");
const evil = renderLinkEmail({
  heading: "إعادة تعيين كلمة المرور",
  intro: "x",
  buttonText: "y",
  confirmationUrl: url,
  email: '"><script>alert(1)</script>@x.com',
});
check("link renderer escapes malicious email", evil.html.includes("&lt;script&gt;") && !evil.html.includes("<script>alert"));
const evilCode = renderCodeEmail("123456", '"><img src=x onerror=alert(1)>@x.com');
check("code renderer escapes malicious email", evilCode.html.includes("&lt;img") && !evilCode.html.includes("<img src=x"));
const evilNotif = renderNotificationEmail("s", "line", '"><svg onload=alert(1)>@x.com');
check("notification renderer escapes malicious email", evilNotif.html.includes("&lt;svg") && !evilNotif.html.includes("<svg onload"));

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
