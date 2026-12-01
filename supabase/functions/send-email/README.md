# send-email — Supabase Auth "Send Email" hook (StickerHub)

Edge Function that receives Supabase Auth's Send Email hook and delivers
the email through **Gmail SMTP** (`smtp.gmail.com:587`, STARTTLS), using the
branded Arabic confirmation template.

Project: `gaecvgfuiacnzdoxthgw` — https://gaecvgfuiacnzdoxthgw.supabase.co
Live site: https://hub.stikora.workers.dev

## Plan availability (verified)

The **Send Email hook is available on the Free plan** — official docs
(supabase.com/docs/guides/auth/auth-hooks): "Send Email | Free, Pro".
(Some third-party guides claim it is Pro-only; that is wrong.)
Custom SMTP and custom email templates in the dashboard are a different,
Pro-gated feature — this hook is the free workaround for both.

## Files

| File | Purpose |
| --- | --- |
| `index.ts` | Deno handler: signature check → content → Gmail SMTP |
| `lib.ts` | Pure logic (URL building, subjects, renderers) — unit-tested |
| `template.ts` | Signup HTML, generated from the canonical template |
| `deno.json` | Import map (`nodemailer`, `standardwebhooks` via esm.sh) |
| `generate-template.mjs` | Regenerates `template.ts` from the source template |
| `build-single-file.mjs` | Assembles `dist-single-file/index.ts` for dashboard paste |
| `dist-single-file/index.ts` | Single self-contained file for the dashboard editor |
| `test-lib.mjs` | Local logic tests (Node, no Deno needed) |

Source template (do not edit the copy here):
`workspace/stickerhub-email-template/confirm-signup.html`

## How it works

1. Supabase Auth calls the function on every auth email, with a signed
   Standard Webhooks request:
   `{ user: { email, ... }, email_data: { token, token_hash, redirect_to,
   email_action_type, site_url, ... } }`
2. The function verifies the signature with `SEND_EMAIL_HOOK_SECRET`
   (dashboard-generated, format `v1,whsec_...` — the prefix is stripped).
3. It builds the confirmation URL in the documented format:
   `{SUPABASE_URL}/auth/v1/verify?token={token_hash}&type={action}&redirect_to={redirect_to}`
   The base is the Supabase Auth server origin (env `SUPABASE_URL`, else
   the function's own origin — same `https://<ref>.supabase.co` origin).
4. It renders the email and sends it via Gmail SMTP. It answers `200 {}`
   once sent. SMTP failures answer `500` so Supabase retries (max 3
   retries inside a 5s budget — keep the function fast).
5. Unknown action types are acknowledged with `200 {}` without sending,
   so they are skipped instead of retried.

### Supported action types

| Type | Email sent |
| --- | --- |
| `signup` | **Required path** — saved template, subject `أكّد بريدك الإلكتروني — StickerHub` |
| `invite` | Branded link email, subject `تمت دعوتك إلى StickerHub` |
| `magiclink`, `email` | Branded link email + 6-digit code line |
| `recovery` | Branded link email, password-reset subject |
| `email_change` | Branded link email, new-email subject |
| `reauthentication` | Code-only email (6-digit `token`) |
| `*_notification` (password/email/phone changed, identity linked/unlinked, MFA enrolled/unenrolled) | Short Arabic notification email |
| anything else | skipped, `200 {}` |

## Secrets (never in code, GitHub, or chat)

Set in Dashboard → **Edge Functions → Secrets** (or `supabase secrets set`):

| Secret | Value |
| --- | --- |
| `GMAIL_USER` | Gmail address used as the sender |
| `GMAIL_APP_PASSWORD` | 16-char Gmail app password (spaces are stripped by the function) |
| `SEND_EMAIL_HOOK_SECRET` | Webhook secret generated in Authentication → Hooks (see below) |
| `SUPABASE_URL` | Optional: `https://gaecvgfuiacnzdoxthgw.supabase.co` (only if the origin derivation ever needs overriding) |

Gmail app password: Google Account → Security → 2-Step Verification must
be ON → App passwords → create one for "Mail". It is shown once (16
characters, usually displayed in 4 groups of 4).

## Deploy (dashboard route — no CLI needed)

1. Dashboard → **Edge Functions** → **Create a new function**
   (or open the existing `send-email` function) → name it `send-email`.
2. Paste the entire contents of `dist-single-file/index.ts` into the
   editor and click **Deploy**.
3. **Disable JWT verification for this function.** The hook calls it with
   a webhook signature, not a user JWT — with verification on, Supabase
   gets 401 and signup breaks. In the dashboard: open the function →
   Settings → turn OFF "Verify JWT" / "Enforce JWT verification".
   (CLI equivalent: `supabase functions deploy send-email --no-verify-jwt`.)
4. Set the three secrets above (Edge Functions → Secrets).
5. Dashboard → **Authentication → Hooks** → **Add Hook → Send Email Hook**:
   - Choose **Edge Function** and pick `send-email` (preferred), or
     choose **HTTPS** and paste the function URL:
     `https://gaecvgfuiacnzdoxthgw.supabase.co/functions/v1/send-email`
   - Copy the generated **Webhook Secret** and save it as the
     `SEND_EMAIL_HOOK_SECRET` function secret (step 4).
   - Enable the hook and save.
6. From this moment **all** Auth emails go through this function,
   including password recovery and notifications — the built-in Supabase
   templates are no longer used.

## Live test (after deploy + secrets + hook)

1. Sign up with a fresh test email on https://hub.stikora.workers.dev.
2. Confirm: the branded Arabic email arrives from the Gmail address,
   subject `أكّد بريدك الإلكتروني — StickerHub`, button links to
   `https://gaecvgfuiacnzdoxthgw.supabase.co/auth/v1/verify?token=...&type=signup&redirect_to=...`,
   and clicking it confirms the account (user shows `email_confirmed_at`).
3. Also test password recovery once (same branded template, reset subject).
4. Clean up: delete the test user in Dashboard → Authentication → Users
   (and its `profiles` row, deleted automatically by the trigger).

## Local tests run (no Deno installed here)

- `node test-lib.mjs` against the real template: **24/24 passed**
  (exact confirmation-URL format, placeholder substitution, HTML
  escaping, subjects per action type, unknown-type skip, no-link guard).
- `tsc --noEmit --strict` on `index.ts` + `lib.ts` + `template.ts`: **OK**
  (minimal Deno stub in /tmp; library types stubbed, not the libs
  themselves — see "Not verified" below).
- `esbuild --bundle` of `index.ts` and of `dist-single-file/index.ts`:
  **OK** (external libs only).

## Not verified (honest limits)

- **No live send was performed.** No Gmail credentials exist yet, the
  function is not deployed, and the hook is not enabled. The SMTP
  handshake with Gmail, the webhook signature verification against a
  real Supabase delivery, and the end-to-end signup email have NOT
  been tested live.
- **Nodemailer under Deno is used per the published Supabase-ecosystem
  pattern** (Mailtrap's Supabase tutorial uses `esm.sh/nodemailer` in an
  Edge Function), but it has not been executed in the Deno runtime here.
  If deploy-time bundling rejects it, the fallback is `npm:nodemailer`
  in `deno.json`, or port `465` with `secure: true` (implicit TLS)
  instead of `587` + STARTTLS.
- The dashboard UI labels (exact "Verify JWT" toggle wording, hook
  creation flow) may differ slightly from the docs; the parent agent
  should confirm them live in the browser task.

## Limits to know

- Gmail personal accounts: ~500 emails/day. Fine for StickerHub's
  volume; switch to a transactional provider if it ever outgrows that.
- The hook has a 5s total budget (invocation + retries). Gmail SMTP
  typically answers in <2s; if it ever exceeds the budget, signup
  fails for the user even if the email later sends.
- The function only sends email; it does not change Supabase's own
  rate limits or the app's signup flow.
