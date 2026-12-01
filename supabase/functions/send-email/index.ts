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

import { Webhook } from "standardwebhooks";
import nodemailer from "nodemailer";
import {
  buildConfirmationUrl,
  getEmailContent,
  type HookPayload,
} from "./lib.ts";
import { CONFIRM_SIGNUP_TEMPLATE } from "./template.ts";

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
