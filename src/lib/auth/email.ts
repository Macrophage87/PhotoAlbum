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
    requireTLS: !e.SMTP_SECURE && smtpRequiresTls(e.SMTP_HOST, e.SMTP_REQUIRE_TLS),
    auth: e.SMTP_USER ? { user: e.SMTP_USER, pass: e.SMTP_PASS } : undefined,
  });
  return transporter;
}

/**
 * Whether a connection that starts in the clear (SMTP_SECURE false, port 587) must switch to TLS before anything is
 * sent. Sign-in links and the relay's password go over it, so by default it must, and a relay that does not offer
 * TLS (or has the offer stripped on the way) is refused rather than sent to in the clear. Every mainstream relay
 * offers it. A relay on this machine or reached by a bare compose service name ("mailpit") is left alone unless
 * SMTP_REQUIRE_TLS says otherwise, since a local test relay usually has no TLS and nothing crosses a network.
 */
export function smtpRequiresTls(host: string, setting: boolean | undefined): boolean {
  if (setting !== undefined) return setting;
  const h = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const local = h === "localhost" || h.endsWith(".localhost") || /^127\./.test(h) || h === "::1" || !/[.:]/.test(h);
  return !local;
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

/**
 * The sign-in email: the link, and (when the request came from a browser) the short code for typing on the screen
 * that asked. The code is for the case where the email is read on a different device from the one being signed in.
 */
/** Said under the code, in the email and on the screen it is typed into: whoever has it can sign in as you. */
export const NEVER_SHARE_CODE = "Never read this code out or send it to anyone. Nobody from the album will ever ask you for it, on the phone or anywhere else.";

export function magicLinkEmail(to: string, link: string, code?: string): Mail {
  const shown = code ? formatSignInCode(code) : "";
  const codeText = code
    ? `\n\nOr type this code on the screen where you asked for this email:\n\n${shown}\n\n${NEVER_SHARE_CODE}\n\nUse the code if you are reading this on a different phone or computer from the one you want to look at the album on.`
    : `\n\nOpen it on the phone or computer you want to look at the album on.`;
  const codeHtml = code
    ? `<p>Or type this code on the screen where you asked for this email:</p><p style="font-size:28px;font-weight:bold;letter-spacing:4px">${shown}</p><p><b>${NEVER_SHARE_CODE}</b></p><p>Use the code if you are reading this on a different phone or computer from the one you want to look at the album on.</p>`
    : `<p>Open it on the phone or computer you want to look at the album on.</p>`;
  return {
    to,
    subject: code ? `Your sign-in code is ${shown}` : "Your sign-in link",
    text: `Sign in to the family album:\n\n${link}\n\nOpen the link and press Sign in.${codeText}\n\nThe link and the code work once and stop working after 15 minutes.\n\nIf you did not ask to sign in, you can ignore this email.`,
    html: `<p>Sign in to the family album:</p><p><a href="${escapeHtml(link)}" style="font-size:18px">Open the album and sign in</a></p><p>Open the link and press <b>Sign in</b>.</p>${codeHtml}<p>The link and the code work once and stop working after 15 minutes.</p><p>If you did not ask to sign in, you can ignore this email.</p>`,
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


/** Told to the member each time a phone is connected to their account, so one they did not connect is noticed. */
export function phoneConnectedEmail(to: string, phoneName: string, accountLink: string): Mail {
  return {
    to,
    subject: "A phone was connected to your family album account",
    text: `The Family Album app on "${phoneName}" was just connected to your account. It can see and change everything you can in the album.\n\nIf that was you, there is nothing to do.\n\nNot you? Sign that phone out here:\n${accountLink}`,
    html: `<p>The Family Album app on <b>${escapeHtml(phoneName)}</b> was just connected to your account. It can see and change everything you can in the album.</p><p>If that was you, there is nothing to do.</p><p>Not you? <a href="${escapeHtml(accountLink)}">Sign that phone out on Your account</a>.</p>`,
  };
}
