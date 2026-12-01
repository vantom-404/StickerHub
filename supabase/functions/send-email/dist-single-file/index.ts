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
  code?: string;
}

/** Generic branded link email (recovery / magic link / invite / email change). */
function renderLinkEmail(opts: LinkEmailOpts): { html: string; text: string } {
  const url = escapeHtml(opts.confirmationUrl);
  const email = escapeHtml(opts.email);
  const codeLine = opts.code
    ? `<tr><td style="padding-top:20px;font-size:15px;line-height:1.9;color:#CBD5E1;">أو استخدم الرمز: <b dir="ltr" style="font-size:20px;letter-spacing:4px;color:#F8FAFC;">${escapeHtml(opts.code)}</b></td></tr>`
    : "";
  const html = `<!DOCTYPE html>
<html dir="rtl" lang="ar">
<head><meta charset="utf-8"></head>
<body style="margin:0;padding:0;background-color:#0B1020;font-family:'Segoe UI',Tahoma,Arial,sans-serif;" dir="rtl">
<table width="100%" cellpadding="0" cellspacing="0" style="background-color:#0B1020;padding:32px 16px;">
<tr><td align="center">
<table width="560" cellpadding="0" cellspacing="0" style="background-color:#151C2F;border-radius:16px;padding:40px 32px;text-align:center;">
<tr><td style="font-size:28px;font-weight:800;color:#F8FAFC;">StickerHub</td></tr>
<tr><td style="padding-top:8px;font-size:15px;color:#25D366;">ملصقات واتساب بروحك أنت</td></tr>
<tr><td style="padding-top:28px;font-size:20px;font-weight:700;color:#F8FAFC;">${escapeHtml(opts.heading)}</td></tr>
<tr><td style="padding-top:16px;font-size:15px;line-height:1.9;color:#CBD5E1;">${escapeHtml(opts.intro)}<br>الحساب: <span dir="ltr">${email}</span></td></tr>
${codeLine}
<tr><td style="padding-top:28px;">
<a href="${url}" style="display:inline-block;background-color:#25D366;color:#06281A;font-size:16px;font-weight:700;text-decoration:none;padding:14px 40px;border-radius:12px;">${escapeHtml(opts.buttonText)}</a>
</td></tr>
<tr><td style="padding-top:28px;font-size:13px;line-height:1.8;color:#94A3B8;">لو الزر ما اشتغلش، انسخ الرابط ده والصقه في المتصفح:<br><a href="${url}" style="color:#25D366;word-break:break-all;" dir="ltr">${url}</a></td></tr>
<tr><td style="padding-top:28px;font-size:12px;line-height:1.8;color:#64748B;">لو إنت مش اللي طلب ده، تجاهل الرسالة دي.</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
  const text = `${opts.heading} — StickerHub\n${opts.intro}\n${opts.confirmationUrl}` +
    (opts.code ? `\nالرمز: ${opts.code}` : "");
  return { html, text };
}

/** Reauthentication: 6-digit code only, no link. */
function renderCodeEmail(code: string, email: string): { html: string; text: string } {
  const html = `<!DOCTYPE html>
<html dir="rtl" lang="ar">
<head><meta charset="utf-8"></head>
<body style="margin:0;padding:0;background-color:#0B1020;font-family:'Segoe UI',Tahoma,Arial,sans-serif;" dir="rtl">
<table width="100%" cellpadding="0" cellspacing="0" style="background-color:#0B1020;padding:32px 16px;">
<tr><td align="center">
<table width="560" cellpadding="0" cellspacing="0" style="background-color:#151C2F;border-radius:16px;padding:40px 32px;text-align:center;">
<tr><td style="font-size:28px;font-weight:800;color:#F8FAFC;">StickerHub</td></tr>
<tr><td style="padding-top:8px;font-size:15px;color:#25D366;">ملصقات واتساب بروحك أنت</td></tr>
<tr><td style="padding-top:28px;font-size:20px;font-weight:700;color:#F8FAFC;">رمز التحقق</td></tr>
<tr><td style="padding-top:16px;font-size:15px;line-height:1.9;color:#CBD5E1;">استخدم الرمز التالي لإكمال التحقق للحساب <span dir="ltr">${escapeHtml(email)}</span>:</td></tr>
<tr><td style="padding-top:20px;font-size:32px;font-weight:800;letter-spacing:8px;color:#25D366;" dir="ltr">${escapeHtml(code)}</td></tr>
<tr><td style="padding-top:28px;font-size:12px;line-height:1.8;color:#64748B;">لو إنت مش اللي طلب ده، تجاهل الرسالة دي.</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
  return { html, text: `رمز التحقق — StickerHub\nالرمز: ${code}` };
}

/** Short notification email (password changed, MFA enrolled, ...). */
function renderNotificationEmail(
  subject: string,
  line: string,
  email: string,
): { html: string; text: string } {
  const html = `<!DOCTYPE html>
<html dir="rtl" lang="ar">
<head><meta charset="utf-8"></head>
<body style="margin:0;padding:0;background-color:#0B1020;font-family:'Segoe UI',Tahoma,Arial,sans-serif;" dir="rtl">
<table width="100%" cellpadding="0" cellspacing="0" style="background-color:#0B1020;padding:32px 16px;">
<tr><td align="center">
<table width="560" cellpadding="0" cellspacing="0" style="background-color:#151C2F;border-radius:16px;padding:40px 32px;text-align:center;">
<tr><td style="font-size:28px;font-weight:800;color:#F8FAFC;">StickerHub</td></tr>
<tr><td style="padding-top:8px;font-size:15px;color:#25D366;">ملصقات واتساب بروحك أنت</td></tr>
<tr><td style="padding-top:28px;font-size:15px;line-height:1.9;color:#CBD5E1;">${escapeHtml(line)}<br>الحساب: <span dir="ltr">${escapeHtml(email)}</span></td></tr>
<tr><td style="padding-top:28px;font-size:12px;line-height:1.8;color:#64748B;">لو إنت مش اللي عمل ده، راجع إعدادات الأمان في حسابك فوراً.</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
  return { html, text: `${subject}\n${line}` };
}

// ---------------------------------------------------------------------------
// Content selection
// ---------------------------------------------------------------------------

const LINK_COPY: Record<string, { heading: string; intro: string; buttonText: string }> = {
  invite: {
    heading: "تمت دعوتك إلى StickerHub",
    intro: "اتدعيت تنضم لـ StickerHub. اضغط الزر التالي لإنشاء حسابك وبدء استخدام المنصة.",
    buttonText: "قبول الدعوة",
  },
  magiclink: {
    heading: "رابط تسجيل الدخول",
    intro: "اضغط الزر التالي لتسجيل الدخول إلى StickerHub.",
    buttonText: "تسجيل الدخول",
  },
  email: {
    heading: "رابط تسجيل الدخول",
    intro: "اضغط الزر التالي لتسجيل الدخول إلى StickerHub.",
    buttonText: "تسجيل الدخول",
  },
  recovery: {
    heading: "إعادة تعيين كلمة المرور",
    intro: "طلبت إعادة تعيين كلمة المرور لحسابك في StickerHub. اضغط الزر التالي لاختيار كلمة مرور جديدة.",
    buttonText: "إعادة تعيين كلمة المرور",
  },
  email_change: {
    heading: "أكّد بريدك الإلكتروني الجديد",
    intro: "طلبت تغيير البريد الإلكتروني لحسابك في StickerHub. اضغط الزر التالي لتأكيد البريد الجديد.",
    buttonText: "تأكيد البريد الجديد",
  },
};

const NOTIFICATION_LINES: Record<string, string> = {
  password_changed_notification: "تم تغيير كلمة المرور لحسابك في StickerHub.",
  email_changed_notification: "تم تغيير البريد الإلكتروني لحسابك في StickerHub.",
  phone_changed_notification: "تم تغيير رقم الهاتف لحسابك في StickerHub.",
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
      text: `أكّد بريدك الإلكتروني — StickerHub\nأهلاً بك في StickerHub! سجّلت حساباً جديداً بالبريد ${email}.\nأكّد بريدك من هنا: ${confirmationUrl}`,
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
    const code = action === "magiclink" || action === "email" ? data.token : undefined;
    const { html, text } = renderLinkEmail({
      heading: copy.heading,
      intro: copy.intro,
      buttonText: copy.buttonText,
      confirmationUrl,
      email,
      code,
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
const CONFIRM_SIGNUP_TEMPLATE = "<!DOCTYPE html>\n<html dir=\"rtl\" lang=\"ar\">\n<head>\n<meta charset=\"utf-8\">\n<title>أكّد بريدك الإلكتروني — StickerHub</title>\n</head>\n<body style=\"margin:0;padding:0;background-color:#0B1020;font-family:'Segoe UI',Tahoma,Arial,sans-serif;\" dir=\"rtl\">\n<table width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" style=\"background-color:#0B1020;padding:32px 16px;\">\n<tr><td align=\"center\">\n<table width=\"560\" cellpadding=\"0\" cellspacing=\"0\" style=\"background-color:#151C2F;border-radius:16px;padding:40px 32px;text-align:center;\">\n<tr><td style=\"font-size:28px;font-weight:800;color:#F8FAFC;\">StickerHub</td></tr>\n<tr><td style=\"padding-top:8px;font-size:15px;color:#25D366;\">ملصقات واتساب بروحك أنت</td></tr>\n<tr><td style=\"padding-top:28px;font-size:20px;font-weight:700;color:#F8FAFC;\">أكّد بريدك الإلكتروني</td></tr>\n<tr><td style=\"padding-top:16px;font-size:15px;line-height:1.9;color:#CBD5E1;\">أهلاً بك في StickerHub! سجّلت حساباً جديداً بالبريد <span dir=\"ltr\">{{ .Email }}</span>.<br>اضغط الزر التالي لتأكيد بريدك وبدء استخدام المنصة.</td></tr>\n<tr><td style=\"padding-top:28px;\">\n<a href=\"{{ .ConfirmationURL }}\" style=\"display:inline-block;background-color:#25D366;color:#06281A;font-size:16px;font-weight:700;text-decoration:none;padding:14px 40px;border-radius:12px;\">تأكيد البريد الإلكتروني</a>\n</td></tr>\n<tr><td style=\"padding-top:28px;font-size:13px;line-height:1.8;color:#94A3B8;\">لو الزر ما اشتغلش، انسخ الرابط ده والصقه في المتصفح:<br><a href=\"{{ .ConfirmationURL }}\" style=\"color:#25D366;word-break:break-all;\" dir=\"ltr\">{{ .ConfirmationURL }}</a></td></tr>\n<tr><td style=\"padding-top:28px;font-size:12px;line-height:1.8;color:#64748B;\">لو إنت مش اللي سجّلت الحساب ده، تجاهل الرسالة دي.</td></tr>\n</table>\n<table width=\"560\" cellpadding=\"0\" cellspacing=\"0\" style=\"text-align:center;padding-top:20px;\">\n<tr><td style=\"font-size:12px;color:#64748B;\">StickerHub — <a href=\"https://hub.stikora.workers.dev\" style=\"color:#25D366;text-decoration:none;\" dir=\"ltr\">hub.stikora.workers.dev</a></td></tr>\n</table>\n</td></tr>\n</table>\n</body>\n</html>\n";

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
