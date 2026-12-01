// lib.ts — pure logic for the StickerHub "Send Email" Auth hook.
// No Deno APIs and no external imports, so this file can be unit-tested
// with plain Node (see the test notes in README.md).
//
// Supabase Auth hook payload (verified against the official docs,
// supabase.com/docs/guides/auth/auth-hooks/send-email-hook):
//   { user: { email, ... },
//     email_data: { token, token_hash, redirect_to, email_action_type,
//                   site_url, token_new, token_hash_new, old_email, ... } }
// The hook expects a 200 response with an (empty) JSON object after the
// email has been sent. A 5xx makes Supabase retry (up to 3 times).

export interface HookUser {
  email?: string;
  id?: string;
}

export interface HookEmailData {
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

export interface HookPayload {
  user?: HookUser;
  email_data?: HookEmailData;
}

export interface EmailContent {
  subject: string;
  html: string;
  text: string;
}

// ---------------------------------------------------------------------------
// Subjects (Arabic)
// ---------------------------------------------------------------------------

export const SUBJECTS: Record<string, string> = {
  signup: "أكّد بريدك الإلكتروني — StickerHub",
  invite: "تمت دعوتك إلى StickerHub",
  magiclink: "رابط تسجيل الدخول — StickerHub",
  email: "رابط تسجيل الدخول — StickerHub",
  recovery: "إعادة تعيين كلمة المرور — StickerHub",
  email_change: "أكّد بريدك الإلكتروني الجديد — StickerHub",
  reauthentication: "رمز التحقق — StickerHub",
};

export const NOTIFICATION_SUBJECTS: Record<string, string> = {
  password_changed_notification: "تم تغيير كلمة المرور — StickerHub",
  email_changed_notification: "تم تغيير البريد الإلكتروني — StickerHub",
  phone_changed_notification: "تم تغيير رقم الهاتف — StickerHub",
  identity_linked_notification: "تم ربط حساب جديد — StickerHub",
  identity_unlinked_notification: "تم إلغاء ربط حساب — StickerHub",
  mfa_factor_enrolled_notification: "تم تفعيل التحقق بخطوتين — StickerHub",
  mfa_factor_unenrolled_notification: "تم إيقاف التحقق بخطوتين — StickerHub",
};

/** Action types that carry a confirmation link (token_hash). */
export const LINK_ACTIONS = new Set([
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

export function escapeHtml(value: string): string {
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
export function buildConfirmationUrl(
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
export function renderSignupEmail(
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
export function renderLinkEmail(opts: LinkEmailOpts): { html: string; text: string } {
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
export function renderCodeEmail(code: string, email: string): { html: string; text: string } {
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
export function renderNotificationEmail(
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
export function getEmailContent(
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
