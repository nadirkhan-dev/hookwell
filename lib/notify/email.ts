import { createTransport, type Transporter } from "nodemailer";
import { env } from "../env";
import { errorMessage, log } from "../log";

/**
 * Email delivery over SMTP.
 *
 * SMTP is optional. Without `SMTP_HOST` configured, email is disabled and the
 * message is logged instead of silently disappearing — a self-hosted operator who
 * has not set up a mail server should still be able to find a reset link rather
 * than being locked out by a feature they never enabled.
 */

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export function emailEnabled(): boolean {
  return Boolean(env.SMTP_HOST);
}

let transporter: Transporter | null = null;

function getTransport(): Transporter | null {
  if (!env.SMTP_HOST) return null;
  if (transporter) return transporter;

  transporter = createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD ?? "" } : undefined,
  });

  return transporter;
}

export async function sendEmail(message: EmailMessage): Promise<{ ok: boolean; error?: string }> {
  const transport = getTransport();

  if (!transport) {
    // Deliberately visible: an operator without SMTP needs a way to complete a
    // reset. The link is a single-use, one-hour credential, and this only
    // reaches the server's own logs.
    log.warn("email not configured — message not sent", {
      to: message.to,
      subject: message.subject,
      body: message.text,
    });
    return { ok: false, error: "smtp_not_configured" };
  }

  try {
    await transport.sendMail({
      from: env.SMTP_FROM,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
    log.info("email sent", { to: message.to, subject: message.subject });
    return { ok: true };
  } catch (error) {
    log.error("email delivery failed", { to: message.to, error: errorMessage(error) });
    return { ok: false, error: errorMessage(error) };
  }
}

/* ── Templates ─────────────────────────────────────────────────────────── */

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function layout(title: string, body: string, action?: { label: string; href: string }): string {
  return `<!doctype html><html><body style="margin:0;background:#f5f7fa;font-family:system-ui,sans-serif;padding:32px">
<div style="max-width:520px;margin:0 auto;background:#fff;border:1px solid #d5dbe6;border-radius:10px;padding:28px">
<p style="margin:0 0 4px;font:600 13px/1 system-ui;letter-spacing:.08em;text-transform:uppercase;color:#f2a03d">Hookwell</p>
<h1 style="margin:0 0 14px;font-size:19px;color:#12151f">${escapeHtml(title)}</h1>
<div style="font-size:14px;line-height:1.6;color:#38415a">${body}</div>
${
  action
    ? `<p style="margin:22px 0 0"><a href="${escapeHtml(action.href)}" style="display:inline-block;background:#f2a03d;color:#12151f;font-weight:600;font-size:14px;text-decoration:none;padding:10px 18px;border-radius:6px">${escapeHtml(action.label)}</a></p>
       <p style="margin:16px 0 0;font-size:12px;color:#6b7690;word-break:break-all">Or paste this into your browser:<br>${escapeHtml(action.href)}</p>`
    : ""
}
</div></body></html>`;
}

export async function sendPasswordResetEmail(input: { to: string; name: string; link: string }) {
  return sendEmail({
    to: input.to,
    subject: "Reset your Hookwell password",
    text: `Hello ${input.name},\n\nUse this link within the next hour to choose a new password:\n${input.link}\n\nIf you did not ask for this, you can ignore it — your password has not changed.`,
    html: layout(
      "Reset your password",
      `<p>Hello ${escapeHtml(input.name)},</p><p>This link works once, and expires in an hour.</p>
       <p>If you did not ask for this, nothing has changed and you can ignore this message.</p>`,
      { label: "Choose a new password", href: input.link },
    ),
  });
}

export async function sendInvitationEmail(input: {
  to: string;
  organizationName: string;
  inviterName: string;
  role: string;
  link: string;
}) {
  return sendEmail({
    to: input.to,
    subject: `${input.inviterName} invited you to ${input.organizationName} on Hookwell`,
    text: `${input.inviterName} has invited you to join ${input.organizationName} on Hookwell as a ${input.role}.\n\nAccept here (the link expires in 7 days):\n${input.link}`,
    html: layout(
      `Join ${input.organizationName}`,
      `<p>${escapeHtml(input.inviterName)} has invited you to join
        <strong>${escapeHtml(input.organizationName)}</strong> as a
        <strong>${escapeHtml(input.role)}</strong>.</p>
       <p>The invitation expires in seven days.</p>`,
      { label: "Accept the invitation", href: input.link },
    ),
  });
}

export async function sendAlertEmail(input: {
  to: string;
  title: string;
  severity: string;
  lines: string[];
  link?: string;
}) {
  const list = input.lines.map((line) => `<li>${escapeHtml(line)}</li>`).join("");
  return sendEmail({
    to: input.to,
    subject: `[Hookwell ${input.severity}] ${input.title}`,
    text: `${input.title}\n\n${input.lines.join("\n")}${input.link ? `\n\n${input.link}` : ""}`,
    html: layout(
      input.title,
      `<ul style="padding-left:18px;margin:0">${list}</ul>`,
      input.link ? { label: "Open Hookwell", href: input.link } : undefined,
    ),
  });
}
