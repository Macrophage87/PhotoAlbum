import nodemailer, { type Transporter } from "nodemailer";
import { env } from "@/lib/env";

/**
 * `html` may be left out for a plain-text message; `replyTo` is where a reply goes instead of SMTP_FROM; `headers`
 * are extra ones, such as the List-Unsubscribe pair on the weekly email.
 */
export type Mail = { to: string; subject: string; text: string; html?: string; replyTo?: string; headers?: Record<string, string> };

let transporter: Transporter | null | undefined;

function getTransporter() {
  if (transporter !== undefined) return transporter;
  const e = env();
  if (!e.SMTP_HOST) {
    transporter = null;
    return transporter;
  }
  transporter = nodemailer.createTransport({
    host: e.SMTP_HOST,
    port: e.SMTP_PORT,
    secure: e.SMTP_SECURE,
    auth: e.SMTP_USER ? { user: e.SMTP_USER, pass: e.SMTP_PASS } : undefined,
  });
  return transporter;
}

/** Sends via SMTP when configured; otherwise logs the message so dev/self-hosters can copy the link. */
export async function sendMail(mail: Mail): Promise<void> {
  const t = getTransporter();
  if (!t) {
    console.log(`\n[mail] To: ${mail.to}${mail.replyTo ? `\n[mail] Reply-To: ${mail.replyTo}` : ""}\n[mail] Subject: ${mail.subject}\n${mail.text}\n`);
    return;
  }
  await t.sendMail({ from: env().SMTP_FROM, ...mail });
}

/** Text made safe to put into an email's HTML: a name like "Tom & Ann <Cieply>" shows as typed, never as markup. */
const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export function magicLinkEmail(to: string, link: string): Mail {
  return {
    to,
    subject: "Your sign-in link",
    text: `Sign in to the family album:\n\n${link}\n\nOpen the link and press Sign in. It works once and expires in 15 minutes.`,
    html: `<p>Sign in to the family album:</p><p><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p><p>Open the link and press <b>Sign in</b>. It works once and expires in 15 minutes.</p>`,
  };
}

export function inviteEmail(to: string, link: string, invitedBy: string): Mail {
  return {
    to,
    subject: "You're invited to the family photo album",
    text: `${invitedBy} invited you to the family photo album.\n\nAccept your invite:\n${link}\n\nThe invite expires in 14 days.`,
    html: `<p>${escapeHtml(invitedBy)} invited you to the family photo album.</p><p><a href="${escapeHtml(link)}">Accept your invite</a></p><p>The invite expires in 14 days.</p>`,
  };
}
