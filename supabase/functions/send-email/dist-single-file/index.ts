// send-email — Supabase Auth "Send Email" hook for StickerHub.
// Receives the hook payload from Supabase Auth and delivers the email
// through Gmail SMTP (smtp.gmail.com:587, STARTTLS) using the branded
// Arabic template.
//
// Deploy with JWT verification DISABLED for this function
// (`supabase functions deploy send-email --no-verify-jwt`, or the
// equivalent toggle in the dashboard) — Supabase calls it with a webhook
// signature, not a user JWT.
//
// Secrets (Edge Functions → Secrets, never in code):
//   GMAIL_USER            Gmail address used as the sender
//   GMAIL_APP_PASSWORD    16-char Gmail app password (spaces are stripped)
//   SEND_EMAIL_HOOK_SECRET  webhook secret from Authentication → Hooks
//                           (format "v1,whsec_..."; the prefix is stripped)
//   SUPABASE_URL          optional override for the /auth/v1/verify base
//                         (defaults to this function's own origin, which is
//                         the same https://<project-ref>.supabase.co origin)
//
// Expected response: 200 with an (empty) JSON object once the email is
// sent. A 5xx makes Supabase retry (up to 3 times inside a 5s budget),
// so SMTP failures return 500; unknown action types return 200 {} so
// they are skipped without retries.

import { Webhook } from "https://esm.sh/standardwebhooks@1.0.0";
import nodemailer from "https://esm.sh/nodemailer@6.9.14";
// ---- inlined from lib.ts ----
interface HookUser {
  email?: string;
  id?: string;
}

interface HookEmailData {
  token?: string;
  token_hash?: string;
  token_new?: string;
  token_hash_new?: string;
  redirect_to?: string;
  email_action_type?: string;
  site_url?: string;
  old_email?: string;
  old_phone?: string;
  provider?: string;
  factor_type?: string;
}

interface HookPayload {
  user?: HookUser;
  email_data?: HookEmailData;
}

interface EmailContent {
  subject: string;
  html: string;
  text: string;
}

// ---------------------------------------------------------------------------
// Subjects (Arabic)
// ---------------------------------------------------------------------------

const SUBJECTS: Record<string, string> = {
  signup: "أكّد بريدك الإلكتروني — StickerHub",
  invite: "تمت دعوتك إلى StickerHub",
  magiclink: "رابط تسجيل الدخول — StickerHub",
  email: "رابط تسجيل الدخول — StickerHub",
  recovery: "إعادة تعيين كلمة المرور — StickerHub",
  email_change: "أكّد بريدك الإلكتروني الجديد — StickerHub",
  reauthentication: "رمز التحقق — StickerHub",
};

const NOTIFICATION_SUBJECTS: Record<string, string> = {
  password_changed_notification: "تم تغيير كلمة المرور — StickerHub",
  email_changed_notification: "تم تغيير البريد الإلكتروني — StickerHub",
  phone_changed_notification: "تم تغيير رقم الهاتف — StickerHub",
  identity_linked_notification: "تم ربط حساب جديد — StickerHub",
  identity_unlinked_notification: "تم إلغاء ربط حساب — StickerHub",
  mfa_factor_enrolled_notification: "تم تفعيل التحقق بخطوتين — StickerHub",
  mfa_factor_unenrolled_notification: "تم إيقاف التحقق بخطوتين — StickerHub",
};

/** Action types that carry a confirmation link (token_hash). */
const LINK_ACTIONS = new Set([
  "signup",
  "invite",
  "magiclink",
  "email",
  "recovery",
  "email_change",
]);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Build the confirmation URL, in the exact format Supabase documents for
 * the Send Email hook:
 *   {base}/auth/v1/verify?token={token_hash}&type={action}&redirect_to={url}
 * `base` must be the Supabase Auth server origin
 * (https://<project-ref>.supabase.co), NOT the app's site URL.
 */
function buildConfirmationUrl(
  base: string,
  tokenHash: string,
  actionType: string,
  redirectTo?: string,
): string {
  const cleanBase = base.replace(/\/+$/, "");
  const params = new URLSearchParams();
  params.set("token", tokenHash);
  params.set("type", actionType);
  if (redirectTo) params.set("redirect_to", redirectTo);
  return `${cleanBase}/auth/v1/verify?${params.toString()}`;
}

// ---------------------------------------------------------------------------
// Shared responsive email design system
// ---------------------------------------------------------------------------

const SITE_URL = "https://hub.stikora.workers.dev";

/**
 * Head + opening markup. `preheader` is the hidden preview line shown in
 * the inbox list — keep it short and specific to the email.
 */
function emailDocStart(title: string, preheader: string): string {
  return `<!DOCTYPE html>
<html dir="rtl" lang="ar">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="dark">
<meta name="supported-color-schemes" content="dark">
<title>${escapeHtml(title)}</title>
<style>
@media only screen and (max-width: 600px) {
  .email-outer { padding: 20px 12px !important; }
  .email-body { padding: 28px 20px !important; }
  .email-heading { font-size: 18px !important; }
  .email-button { display: block !important; width: 100% !important; box-sizing: border-box; }
}
</style>
</head>
<body style="margin:0;padding:0;background-color:#0B1020;font-family:'Segoe UI',Tahoma,Arial,sans-serif;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;" dir="rtl">
<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">${escapeHtml(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#0B1020;">
<tr><td align="center" class="email-outer" style="padding:32px 16px;">
<table role="presentation" class="email-card" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background-color:#151C2F;border-radius:20px;">
<tr><td class="email-body" style="padding:40px 32px;text-align:center;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="text-align:center;">`;
}

/** Brand header: wordmark, tagline, green rule. Shared by every email.
 * The wordmark cell is dir="ltr": in the RTL body the two Latin runs
 * would otherwise render as "Hub Sticker". */
function emailHeader(): string {
  return `<tr><td dir="ltr" style="font-size:28px;font-weight:800;color:#F8FAFC;line-height:1.3;">Sticker<span style="background-color:#25D366;color:#FFFFFF;border-radius:8px;padding:2px 10px;display:inline-block;">Hub</span></td></tr>
<tr><td style="padding-top:6px;font-size:14px;color:#25D366;">ملصقات واتساب بتصميمك أنت</td></tr>
<tr><td style="padding-top:20px;"><table role="presentation" align="center" width="48" cellpadding="0" cellspacing="0" border="0"><tr><td style="background-color:#25D366;height:3px;border-radius:2px;font-size:0;line-height:0;">&nbsp;</td></tr></table></td></tr>`;
}

/** Large section heading (h1). */
function rowHeading(text: string): string {
  return `<tr><td class="email-heading" style="padding-top:28px;font-size:19px;font-weight:700;color:#F8FAFC;line-height:1.5;">${escapeHtml(text)}</td></tr>`;
}

/** Body paragraph (h2, smaller than the heading; already-escaped HTML allowed). */
function rowBody(html: string): string {
  return `<tr><td style="padding-top:16px;font-size:13px;line-height:1.9;color:#CBD5E1;">${html}</td></tr>`;
}

/** Primary call-to-action button — small and compact (~40px tall; full-width on mobile). */
function rowButton(url: string, label: string): string {
  return `<tr><td style="padding-top:28px;">
<a class="email-button" href="${escapeHtml(url)}" style="display:inline-block;background-color:#25D366;color:#06281A;font-size:14px;font-weight:700;text-decoration:none;padding:10px 28px;border-radius:10px;mso-padding-alt:10px 28px;">${escapeHtml(label)}</a>
</td></tr>`;
}

/** Plain instruction row for when the button does not work. The URL is
 * deliberately NOT printed as text: the confirmation token lives inside
 * the button's link only, never as readable text in the email body. */
function rowFallbackLink(): string {
  return `<tr><td style="padding-top:28px;font-size:12px;line-height:1.8;color:#94A3B8;">لو الزر ما اشتغلش، انسخ رابط الزر (بالضغط المطوّل عليه أو بالزر الأيمن) والصقه في المتصفح.</td></tr>`;
}

/** 6-digit code in a bordered box. */
function rowCodeBox(code: string, fontSize = 28): string {
  return `<tr><td style="padding-top:24px;">
<table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td style="background-color:#0B1020;border:1px solid #26314A;border-radius:12px;padding:16px 28px;font-size:${fontSize}px;font-weight:800;letter-spacing:6px;color:#25D366;" dir="ltr">${escapeHtml(code)}</td></tr></table>
</td></tr>`;
}

/** Account line shown under the intro of link/code emails. */
function accountLine(email: string): string {
  return `<br>الحساب: <span dir="ltr">${escapeHtml(email)}</span>`;
}

/**
 * Footer: safety line, divider, site line. `safetyLine` is the
 * "if this wasn't you" wording — it must stay in every email.
 */
function emailFooter(safetyLine: string): string {
  return `<tr><td style="padding-top:28px;font-size:11px;line-height:1.8;color:#64748B;">${escapeHtml(safetyLine)}</td></tr>
<tr><td style="padding-top:28px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="height:1px;background-color:#26314A;font-size:0;line-height:0;">&nbsp;</td></tr></table></td></tr>
<tr><td style="padding-top:20px;font-size:11px;line-height:1.8;color:#64748B;"><span dir="ltr">StickerHub — <a href="${SITE_URL}" style="color:#25D366;text-decoration:none;" dir="ltr">hub.stikora.workers.dev</a></span><br>رسالة تلقائية من StickerHub — يُرجى عدم الرد عليها.</td></tr>`;
}

/** Close the inner table, card, outer table, body and html. */
function emailDocEnd(): string {
  return `</table>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

/**
 * Full email document from content rows. Every renderer goes through
 * here so the four emails cannot drift apart again.
 */
function emailShell(opts: {
  title: string;
  preheader: string;
  content: string;
  safetyLine: string;
}): string {
  return (
    emailDocStart(opts.title, opts.preheader) +
    emailHeader() +
    opts.content +
    emailFooter(opts.safetyLine) +
    emailDocEnd()
  );
}

// ---------------------------------------------------------------------------
// Renderers
// ---------------------------------------------------------------------------

/** Signup email: the saved StickerHub template, placeholders substituted. */
function renderSignupEmail(
  email: string,
  confirmationUrl: string,
  template: string,
): string {
  return template
    .split("{{ .Email }}").join(escapeHtml(email))
    .split("{{ .ConfirmationURL }}").join(escapeHtml(confirmationUrl));
}

interface LinkEmailOpts {
  heading: string;
  intro: string;
  buttonText: string;
  confirmationUrl: string;
  email: string;
}

/** Generic branded link email (recovery / magic link / invite / email change). */
function renderLinkEmail(opts: LinkEmailOpts): { html: string; text: string } {
  const html = emailShell({
    title: `${opts.heading} — StickerHub`,
    preheader: opts.heading,
    content:
      rowHeading(opts.heading) +
      rowBody(`${escapeHtml(opts.intro)}${accountLine(opts.email)}`) +
      rowButton(opts.confirmationUrl, opts.buttonText) +
      rowFallbackLink(),
    safetyLine: "إذا لم تكن أنت من طلب ذلك، تجاهل هذه الرسالة — لن يحدث أي تغيير في حسابك.",
  });
  const text =
    `${opts.heading} — StickerHub\n${opts.intro}\nالحساب: ${opts.email}\n` +
    `${opts.buttonText}: ${opts.confirmationUrl}\n` +
    `إذا لم تكن أنت من طلب ذلك، تجاهل هذه الرسالة — لن يحدث أي تغيير في حسابك.`;
  return { html, text };
}

/** Reauthentication: 6-digit code only, no link. */
function renderCodeEmail(code: string, email: string): { html: string; text: string } {
  const html = emailShell({
    title: "رمز التحقق — StickerHub",
    preheader: "رمز التحقق الخاص بك في StickerHub.",
    content:
      rowHeading("رمز التحقق") +
      rowBody(`استخدم الرمز التالي لإكمال عملية التحقق لحسابك.${accountLine(email)}`) +
      rowCodeBox(code) +
      rowBody("لا تشارك هذا الرمز مع أحد — فريق StickerHub لن يطلبه منك أبداً."),
    safetyLine: "إذا لم تكن أنت من طلب هذا الرمز، تجاهل هذه الرسالة.",
  });
  return {
    html,
    text: `رمز التحقق — StickerHub\nاستخدم الرمز التالي لإكمال عملية التحقق لحساب ${email}: ${code}\nلا تشارك هذا الرمز مع أحد.\nإذا لم تكن أنت من طلب هذا الرمز، تجاهل هذه الرسالة.`,
  };
}

/** Short notification email (password changed, MFA enrolled, ...). */
function renderNotificationEmail(
  subject: string,
  line: string,
  email: string,
): { html: string; text: string } {
  const html = emailShell({
    title: `${subject}`,
    preheader: subject,
    content:
      rowHeading("تنبيه أمني") +
      rowBody(`${escapeHtml(line)}${accountLine(email)}`),
    safetyLine: "إذا لم تكن أنت من قام بذلك، راجع إعدادات الأمان في حسابك فوراً وغيّر كلمة المرور.",
  });
  return {
    html,
    text: `${subject}\n${line}\nالحساب: ${email}\nإذا لم تكن أنت من قام بذلك، راجع إعدادات الأمان في حسابك فوراً وغيّر كلمة المرور.`,
  };
}

// ---------------------------------------------------------------------------
// Content selection
// ---------------------------------------------------------------------------

const LINK_COPY: Record<string, { heading: string; intro: string; buttonText: string }> = {
  invite: {
    heading: "تمت دعوتك إلى StickerHub",
    intro: "وصلتك دعوة للانضمام إلى StickerHub — منصّة ملصقات واتساب. اضغط الزر بالأسفل لقبول الدعوة وإنشاء حسابك، وابدأ بصنع ملصقات بتصميمك.",
    buttonText: "قبول الدعوة",
  },
  magiclink: {
    heading: "رابط تسجيل الدخول",
    intro: "طلبت رابطاً لتسجيل الدخول إلى حسابك في StickerHub. اضغط الزر بالأسفل للدخول مباشرة — الرابط يعمل لمرة واحدة.",
    buttonText: "تسجيل الدخول",
  },
  email: {
    heading: "رابط تسجيل الدخول",
    intro: "طلبت رابطاً لتسجيل الدخول إلى حسابك في StickerHub. اضغط الزر بالأسفل للدخول مباشرة — الرابط يعمل لمرة واحدة.",
    buttonText: "تسجيل الدخول",
  },
  recovery: {
    heading: "إعادة تعيين كلمة المرور",
    intro: "طلبت إعادة تعيين كلمة المرور لحسابك في StickerHub. اضغط الزر بالأسفل لاختيار كلمة مرور جديدة. وإذا لم تكن أنت من طلب ذلك، تجاهل هذه الرسالة — ستبقى كلمة مرورك الحالية كما هي.",
    buttonText: "إعادة تعيين كلمة المرور",
  },
  email_change: {
    heading: "أكّد بريدك الإلكتروني الجديد",
    intro: "طلبت تغيير البريد الإلكتروني المرتبط بحسابك في StickerHub إلى هذا البريد. اضغط الزر بالأسفل لتأكيد بريدك الجديد وإتمام التغيير.",
    buttonText: "تأكيد البريد الجديد",
  },
};

const NOTIFICATION_LINES: Record<string, string> = {
  password_changed_notification: "تم تغيير كلمة المرور الخاصة بحسابك في StickerHub.",
  email_changed_notification: "تم تغيير البريد الإلكتروني المرتبط بحسابك في StickerHub.",
  phone_changed_notification: "تم تغيير رقم الهاتف المرتبط بحسابك في StickerHub.",
  identity_linked_notification: "تم ربط حساب خارجي جديد بحسابك في StickerHub.",
  identity_unlinked_notification: "تم إلغاء ربط حساب خارجي من حسابك في StickerHub.",
  mfa_factor_enrolled_notification: "تم تفعيل التحقق بخطوتين لحسابك في StickerHub.",
  mfa_factor_unenrolled_notification: "تم إيقاف التحقق بخطوتين لحسابك في StickerHub.",
};

/**
 * Build the email for a hook payload. Returns null for action types this
 * function intentionally does not send for (unknown future types) — the
 * caller should then answer 200 {} so Supabase does not retry.
 */
function getEmailContent(
  payload: HookPayload,
  confirmationUrl: string,
  signupTemplate: string,
): EmailContent | null {
  const email = payload.user?.email ?? "";
  const data = payload.email_data ?? {};
  const action = data.email_action_type ?? "";

  if (action === "signup") {
    if (!confirmationUrl) return null; // no link to confirm with
    const html = renderSignupEmail(email, confirmationUrl, signupTemplate);
    return {
      subject: SUBJECTS.signup,
      html,
      text: `أكّد بريدك الإلكتروني — StickerHub\nأهلاً بك في StickerHub! أنشأت حساباً جديداً بالبريد ${email}.\nاضغط الزر بالأسفل لتأكيد بريدك الإلكتروني وبدء صنع ملصقات واتساب بتصميمك.\nأكّد بريدك من هنا: ${confirmationUrl}\nإذا لم تكن أنت من أنشأ هذا الحساب، تجاهل هذه الرسالة.`,
    };
  }

  if (action === "reauthentication") {
    const code = data.token ?? "";
    if (!code) return null;
    const { html, text } = renderCodeEmail(code, email);
    return { subject: SUBJECTS.reauthentication, html, text };
  }

  if (LINK_ACTIONS.has(action)) {
    const copy = LINK_COPY[action];
    if (!copy || !confirmationUrl) return null;
    const { html, text } = renderLinkEmail({
      heading: copy.heading,
      intro: copy.intro,
      buttonText: copy.buttonText,
      confirmationUrl,
      email,
    });
    return { subject: SUBJECTS[action], html, text };
  }

  if (NOTIFICATION_SUBJECTS[action]) {
    const subject = NOTIFICATION_SUBJECTS[action];
    const { html, text } = renderNotificationEmail(
      subject,
      NOTIFICATION_LINES[action],
      email,
    );
    return { subject, html, text };
  }

  return null;
}

// ---- end of lib.ts ----
// ---- inlined from template.ts (generated) ----
// AUTO-GENERATED by generate-template.mjs — do not edit by hand.
// Source: workspace/stickerhub-email-template/confirm-signup.html
// Re-run `node generate-template.mjs` after changing the source template.
const CONFIRM_SIGNUP_TEMPLATE = "<!DOCTYPE html>\n<html dir=\"rtl\" lang=\"ar\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<meta name=\"x-apple-disable-message-reformatting\">\n<meta name=\"color-scheme\" content=\"dark\">\n<meta name=\"supported-color-schemes\" content=\"dark\">\n<title>أكّد بريدك الإلكتروني — StickerHub</title>\n<style>\n@media only screen and (max-width: 600px) {\n  .email-outer { padding: 20px 12px !important; }\n  .email-body { padding: 28px 20px !important; }\n  .email-heading { font-size: 18px !important; }\n  .email-button { display: block !important; width: 100% !important; box-sizing: border-box; }\n}\n</style>\n</head>\n<body style=\"margin:0;padding:0;background-color:#0B1020;font-family:'Segoe UI',Tahoma,Arial,sans-serif;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;\" dir=\"rtl\">\n<div style=\"display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;\">أكّد بريدك الإلكتروني وابدأ بصنع ملصقات واتساب بتصميمك.</div>\n<table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\" style=\"background-color:#0B1020;\">\n<tr><td align=\"center\" class=\"email-outer\" style=\"padding:32px 16px;\">\n<table role=\"presentation\" class=\"email-card\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\" style=\"width:100%;max-width:600px;background-color:#151C2F;border-radius:20px;\">\n<tr><td class=\"email-body\" style=\"padding:40px 32px;text-align:center;\">\n<table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\" style=\"text-align:center;\">\n<tr><td dir=\"ltr\" style=\"font-size:28px;font-weight:800;color:#F8FAFC;line-height:1.3;\">Sticker<span style=\"background-color:#25D366;color:#FFFFFF;border-radius:8px;padding:2px 10px;display:inline-block;\">Hub</span></td></tr>\n<tr><td style=\"padding-top:6px;font-size:14px;color:#25D366;\">ملصقات واتساب بتصميمك أنت</td></tr>\n<tr><td style=\"padding-top:20px;\"><table role=\"presentation\" align=\"center\" width=\"48\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\"><tr><td style=\"background-color:#25D366;height:3px;border-radius:2px;font-size:0;line-height:0;\">&nbsp;</td></tr></table></td></tr>\n<tr><td class=\"email-heading\" style=\"padding-top:28px;font-size:19px;font-weight:700;color:#F8FAFC;line-height:1.5;\">أكّد بريدك الإلكتروني</td></tr>\n<tr><td style=\"padding-top:16px;font-size:13px;line-height:1.9;color:#CBD5E1;\">أهلاً بك في StickerHub! أنشأت حساباً جديداً بالبريد <span dir=\"ltr\">{{ .Email }}</span>.<br>اضغط الزر بالأسفل لتأكيد بريدك الإلكتروني، وابدأ بصنع ملصقات واتساب بتصميمك.</td></tr>\n<tr><td style=\"padding-top:28px;\">\n<a class=\"email-button\" href=\"{{ .ConfirmationURL }}\" style=\"display:inline-block;background-color:#25D366;color:#06281A;font-size:14px;font-weight:700;text-decoration:none;padding:10px 28px;border-radius:10px;mso-padding-alt:10px 28px;\">تأكيد البريد الإلكتروني</a>\n</td></tr>\n<tr><td style=\"padding-top:28px;font-size:12px;line-height:1.8;color:#94A3B8;\">لو الزر ما اشتغلش، انسخ رابط الزر (بالضغط المطوّل عليه أو بالزر الأيمن) والصقه في المتصفح.</td></tr>\n<tr><td style=\"padding-top:28px;font-size:11px;line-height:1.8;color:#64748B;\">إذا لم تكن أنت من أنشأ هذا الحساب، تجاهل هذه الرسالة.</td></tr>\n<tr><td style=\"padding-top:28px;\"><table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\"><tr><td style=\"height:1px;background-color:#26314A;font-size:0;line-height:0;\">&nbsp;</td></tr></table></td></tr>\n<tr><td style=\"padding-top:20px;font-size:11px;line-height:1.8;color:#64748B;\"><span dir=\"ltr\">StickerHub — <a href=\"https://hub.stikora.workers.dev\" style=\"color:#25D366;text-decoration:none;\" dir=\"ltr\">hub.stikora.workers.dev</a></span><br>رسالة تلقائية من StickerHub — يُرجى عدم الرد عليها.</td></tr>\n</table>\n</td></tr>\n</table>\n</td></tr>\n</table>\n</body>\n</html>\n";

// ---- end of template.ts ----

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Base origin for /auth/v1/verify — the Supabase Auth server origin. */
function verifyBase(req: Request, payload: HookPayload): string {
  const envUrl = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/+$/, "");
  if (envUrl) return envUrl;
  // Edge Functions run on https://<project-ref>.supabase.co, the same
  // origin that serves /auth/v1/verify.
  const origin = new URL(req.url).origin;
  if (origin.includes(".supabase.co")) return origin;
  // Last resort: the payload site_url, only if it is a Supabase URL.
  const siteUrl = (payload.email_data?.site_url ?? "").replace(/\/+$/, "");
  if (siteUrl.includes(".supabase.co")) return siteUrl;
  return origin;
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== "POST") {
    return json({ error: "method not allowed" }, 405);
  }

  const rawBody = await req.text();

  // --- Verify the Standard Webhooks signature (when a secret is set) ---
  const hookSecret = Deno.env.get("SEND_EMAIL_HOOK_SECRET") ?? "";
  let payload: HookPayload;
  if (hookSecret) {
    try {
      const secret = hookSecret.replace(/^v1,whsec_/, "");
      const wh = new Webhook(secret);
      payload = wh.verify(rawBody, Object.fromEntries(req.headers)) as HookPayload;
    } catch (err) {
      console.error(
        "send-email: invalid webhook signature",
        err instanceof Error ? err.message : String(err),
      );
      return json({ error: "invalid signature" }, 401);
    }
  } else {
    console.warn(
      "send-email: SEND_EMAIL_HOOK_SECRET is not set; skipping signature verification",
    );
    try {
      payload = JSON.parse(rawBody) as HookPayload;
    } catch {
      return json({ error: "invalid JSON" }, 400);
    }
  }

  const email = payload?.user?.email ?? "";
  const data = payload?.email_data ?? {};
  const action = data.email_action_type ?? "";
  if (!email || !action) {
    return json({ error: "invalid payload" }, 400);
  }

  // --- Build the confirmation URL and the email content ---
  const base = verifyBase(req, payload);
  const confirmationUrl = data.token_hash
    ? buildConfirmationUrl(base, data.token_hash, action, data.redirect_to)
    : "";
  const content = getEmailContent(payload, confirmationUrl, CONFIRM_SIGNUP_TEMPLATE);
  if (!content) {
    // Unknown / non-sendable action type: acknowledge without sending so
    // Supabase does not retry.
    console.log(`send-email: skipped unsupported action_type=${action} to=${email}`);
    return json({}, 200);
  }

  // --- Gmail SMTP credentials (from secrets only) ---
  const gmailUser = Deno.env.get("GMAIL_USER") ?? "";
  const gmailPass = (Deno.env.get("GMAIL_APP_PASSWORD") ?? "").replace(/\s+/g, "");
  if (!gmailUser || !gmailPass) {
    console.error("send-email: GMAIL_USER / GMAIL_APP_PASSWORD not configured");
    return json({ error: "email not configured" }, 500);
  }

  // --- Send via smtp.gmail.com:587 + STARTTLS ---
  try {
    const transporter = nodemailer.createTransport({
      host: "smtp.gmail.com",
      port: 587,
      secure: false, // STARTTLS on 587 (not implicit TLS)
      requireTLS: true,
      auth: { user: gmailUser, pass: gmailPass },
      connectionTimeout: 5000,
      greetingTimeout: 5000,
      socketTimeout: 10000,
    });

    const info = await transporter.sendMail({
      from: `"StickerHub" <${gmailUser}>`,
      to: email,
      subject: content.subject,
      html: content.html,
      text: content.text,
    });

    // Log only non-secret metadata.
    console.log(
      `send-email: sent action=${action} to=${email} messageId=${info.messageId ?? ""}`,
    );
    return json({}, 200);
  } catch (err) {
    console.error(
      `send-email: SMTP send failed action=${action} to=${email}`,
      err instanceof Error ? err.message : String(err),
    );
    return json({ error: "send failed" }, 500);
  }
});
