import nodemailer, { type Transporter } from "nodemailer";
import { env } from "@/lib/env";
import { formatSignInCode } from "./sign-in-code";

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

/**
 * The sign-in email: the link, and (when the request came from a browser) the short code for typing on the screen
 * that asked. The code is for the case where the email is read on a different device from the one being signed in.
 */
export function magicLinkEmail(to: string, link: string, code?: string): Mail {
  const shown = code ? formatSignInCode(code) : "";
  const codeText = code
    ? `\n\nOr type this code on the screen where you asked for this email:\n\n${shown}\n\nUse the code if you are reading this on a different phone or computer from the one you want to look at the album on.`
    : `\n\nOpen it on the phone or computer you want to look at the album on.`;
  const codeHtml = code
    ? `<p>Or type this code on the screen where you asked for this email:</p><p style="font-size:28px;font-weight:bold;letter-spacing:4px">${shown}</p><p>Use the code if you are reading this on a different phone or computer from the one you want to look at the album on.</p>`
    : `<p>Open it on the phone or computer you want to look at the album on.</p>`;
  return {
    to,
    subject: code ? `Your sign-in code is ${shown}` : "Your sign-in link",
    text: `Sign in to the family album:\n\n${link}\n\nOpen the link and press Sign in.${codeText}\n\nThe link and the code work once and stop working after 15 minutes.\n\nIf you did not ask to sign in, you can ignore this email.`,
    html: `<p>Sign in to the family album:</p><p><a href="${link}" style="font-size:18px">Open the album and sign in</a></p><p>Open the link and press <b>Sign in</b>.</p>${codeHtml}<p>The link and the code work once and stop working after 15 minutes.</p><p>If you did not ask to sign in, you can ignore this email.</p>`,
  };
}

export function inviteEmail(to: string, link: string, invitedBy: string): Mail {
  return {
    to,
    subject: "You're invited to the family photo album",
    text: `${invitedBy} invited you to the family photo album.\n\nAccept your invite:\n${link}\n\nThe invite expires in 14 days.`,
    html: `<p>${invitedBy} invited you to the family photo album.</p><p><a href="${link}">Accept your invite</a></p><p>The invite expires in 14 days.</p>`,
  };
}
