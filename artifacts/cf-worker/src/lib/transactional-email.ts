import type { Env } from "../types";

export type EmailTemplateKey =
  | "welcome"
  | "domain_verified"
  | "domain_registered"
  | "domain_registration_review"
  | "domain_registration_refunded"
  | "domain_payment_reminder"
  | "domain_payment_expired"
  | "domain_expiry_reminder"
  | "domain_expired"
  | "new_login_ip"
  | "password_reset"
  | "site_paused";

export interface EmailOutboxMessage {
  id: string;
  event_key: string;
  recipient_email: string;
  recipient_name: string | null;
  template_key: EmailTemplateKey;
  payload: Record<string, unknown> | null;
  attempts: number;
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

const SITE_URL = "https://cloud.afuchat.com";
const LOGO_URL = `${SITE_URL}/afucloud-email-logo.png`;
const FROM = "AfuCloud <no-reply@afuchat.com>";

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function decodeHtmlText(value: string): string {
  return value
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'");
}

function cleanText(value: unknown, fallback: string, maxLength = 200): string {
  if (typeof value !== "string") return fallback;
  return value.replace(/[\r\n\t]+/g, " ").trim().slice(0, maxLength) || fallback;
}

/**
 * The plan problem behind a billing pause, phrased for the sentence
 * "<site> stopped serving because …". The reason is stored on the site row by
 * the plan enforcement, so a pause a person made by hand never reaches here.
 */
function pauseReasonClause(value: unknown): string {
  switch (cleanText(value, "", 40)) {
    case "plan_expired":
      return "the hosting fees that keep it online were not renewed, so its plan ended";
    case "plan_limit":
      return "the hosting plan on the account does not cover every site it hosts";
    case "usage_limit":
      return "the account is using more storage than its hosting plan pays for";
    default:
      return "its hosting plan no longer covers it";
  }
}

function formatDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return new Intl.DateTimeFormat("en", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  }).format(date);
}

/** Domains named in a reservation email, always read back as plain text. */
function payloadDomains(payload: Record<string, unknown>): string[] {
  const list = Array.isArray(payload.domains) ? payload.domains : [];
  const domains = list
    .map(value => cleanText(value, "", 253))
    .filter(Boolean)
    .slice(0, 10);
  if (domains.length) return domains;
  const single = cleanText(payload.domain, "", 253);
  return single ? [single] : [];
}

/**
 * The hosted checkout the reservation was created with. Anything that is not an
 * https URL falls back to the dashboard, so a tampered payload cannot redirect.
 */
function checkoutUrl(payload: Record<string, unknown>): string {
  const candidate = typeof payload.purchaseUrl === "string" ? payload.purchaseUrl : "";
  try {
    if (new URL(candidate).protocol === "https:") return candidate;
  } catch {
    // Fall through to the dashboard.
  }
  return `${SITE_URL}/domains`;
}

function formatDateTime(value: unknown): string {
  if (typeof value !== "string") return "just now";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "just now";
  return `${new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(date)} UTC`;
}

function emailCopy(template: EmailTemplateKey, payload: Record<string, unknown>, recipientName: string | null) {
  const name = escapeHtml(cleanText(recipientName, "there", 80));
  const domain = escapeHtml(cleanText(payload.domain, "your domain", 253));
  const expires = formatDate(payload.expiresAt);
  const expiryLine = expires ? `The current registration expires on ${escapeHtml(expires)}.` : "";
  const rawDays = Number(payload.daysUntilExpiry);
  const days = Number.isFinite(rawDays) ? Math.max(0, Math.floor(rawDays)) : 1;

  switch (template) {
    case "welcome":
      return {
        subject: "Welcome to AfuCloud",
        preheader: "Your AfuCloud account is ready.",
        title: `Welcome, ${name}`,
        paragraphs: [
          "Your email is confirmed and your AfuCloud account is ready.",
          "Manage your image delivery, connected domains, and account settings from your dashboard.",
        ],
        action: { label: "Open AfuCloud", url: `${SITE_URL}/dashboard` },
      };
    case "domain_verified":
      return {
        subject: `${cleanText(payload.domain, "Your domain", 180)} is verified`,
        preheader: "AfuCloud confirmed ownership of your domain.",
        title: "Domain verified",
        paragraphs: [
          `AfuCloud confirmed ownership of ${domain}.`,
          "You can now manage its hostnames and connection settings in AfuCloud.",
        ],
        action: { label: "Manage domains", url: `${SITE_URL}/domains` },
      };
    case "domain_registered":
      return {
        subject: `${cleanText(payload.domain, "Your domain", 180)} is registered`,
        preheader: "Your domain registration is complete.",
        title: "Domain registration complete",
        paragraphs: [
          `${domain} is now registered through AfuCloud.`,
          expiryLine || "Open AfuCloud to review the domain registration details.",
        ],
        action: { label: "View domain details", url: `${SITE_URL}/domains` },
      };
    case "domain_registration_review":
      return {
        subject: `Update on ${cleanText(payload.domain, "your domain order", 180)}`,
        preheader: "AfuCloud is reviewing your domain registration.",
        title: "Your order needs review",
        paragraphs: [
          `AfuCloud needs more time to confirm the registration of ${domain}.`,
          "Please do not submit another order. We will email you when the status changes.",
        ],
        action: { label: "View order status", url: `${SITE_URL}/domains` },
      };
    case "domain_registration_refunded":
      return {
        subject: `Refund confirmed for ${cleanText(payload.domain, "your domain order", 180)}`,
        preheader: "AfuCloud could not complete the domain registration.",
        title: "Your order was refunded",
        paragraphs: [
          `AfuCloud could not complete the registration of ${domain}.`,
          "The payment was refunded to its original payment method. The time it takes to appear can vary by bank.",
        ],
        action: { label: "Review domain orders", url: `${SITE_URL}/domains` },
      };
    case "domain_payment_reminder": {
      const domains = payloadDomains(payload);
      const names = escapeHtml(domains.join(", ")) || "your reserved domains";
      const rawDaysLeft = Number(payload.daysLeft);
      const daysLeft = Number.isFinite(rawDaysLeft) ? Math.max(1, Math.floor(rawDaysLeft)) : 3;
      const single = domains.length === 1;
      return {
        subject: single
          ? `Complete payment to keep ${cleanText(domains[0], "your domain", 180)}`
          : `Complete payment to keep your ${domains.length} reserved domains`,
        preheader: "Your AfuCloud domain reservation is still waiting for payment.",
        title: "Complete your domain payment",
        paragraphs: [
          `${names} ${single ? "is" : "are"} reserved on AfuCloud and still waiting for payment.`,
          `The reservation is released after 7 days, so ${daysLeft === 1 ? "one day" : `${daysLeft} days`} remain before ${single ? "it becomes" : "they become"} available to others.`,
          "Open AfuCloud to finish the payment, or use the button below.",
        ],
        action: { label: "Complete payment", url: checkoutUrl(payload) },
      };
    }
    case "domain_payment_expired": {
      const domains = payloadDomains(payload);
      const names = escapeHtml(domains.join(", ")) || "your reserved domains";
      const single = domains.length === 1;
      return {
        subject: "Your domain reservation was cancelled",
        preheader: "The unpaid reservation was released.",
        title: "Reservation cancelled",
        paragraphs: [
          `The reservation for ${names} was cancelled because the payment was not completed within 7 days.`,
          `${single ? "The domain is" : "The domains are"} available to anyone again. Search for ${single ? "it" : "them"} in AfuCloud if you still want to buy ${single ? "it" : "them"}.`,
        ],
        action: { label: "Search domains", url: `${SITE_URL}/domains` },
      };
    }
    case "domain_expiry_reminder": {
      const duration = days === 1 ? "one day" : `${Math.max(1, days)} days`;
      return {
        subject: `${cleanText(payload.domain, "Your domain", 180)} expires in ${duration}`,
        preheader: "Review your domain registration before it expires.",
        title: "Domain expiration reminder",
        paragraphs: [
          `${domain} is scheduled to expire in ${duration}${expires ? `, on ${escapeHtml(expires)}` : ""}.`,
          "AfuCloud renewal checkout is not available yet. Open your domain details to review the registration and next steps.",
        ],
        action: { label: "Review domain details", url: `${SITE_URL}/domains` },
      };
    }
    case "password_reset": {
      // Only AfuCloud's own reset page is ever linked, so a tampered payload
      // cannot turn this email into an open redirect.
      const candidate = typeof payload.resetUrl === "string" ? payload.resetUrl : "";
      const resetUrl = candidate.startsWith(`${SITE_URL}/reset-password?`)
        ? candidate
        : `${SITE_URL}/forgot-password`;
      return {
        subject: "Reset your AfuCloud password",
        preheader: "Use this link to choose a new AfuCloud password.",
        title: "Reset your password",
        paragraphs: [
          `Hi ${name}, we received a request to reset the password for your AfuCloud account.`,
          "This link can be used once and expires in 60 minutes.",
          "If you did not ask for this, you can ignore this email — your password stays the same.",
        ],
        action: { label: "Choose a new password", url: resetUrl },
      };
    }
    case "new_login_ip": {
      const ip = escapeHtml(cleanText(payload.ip, "an unknown address", 45));
      const device = escapeHtml(cleanText(payload.userAgent, "an unrecognised device", 180));
      const when = escapeHtml(formatDateTime(payload.loginAt));
      const location = cleanText(payload.location, "", 120);
      const details = [
        location ? `Location: ${escapeHtml(location)}` : null,
        `Device: ${device}`,
        `Address: ${ip}`,
        `Time: ${when}`,
      ].filter(Boolean).join(" · ");
      return {
        subject: "New device signed in to your AfuCloud account",
        preheader: "AfuCloud saw a sign-in from a device it has not seen on your account before.",
        title: "New device signed in",
        paragraphs: [
          `Your AfuCloud account was signed in to from a device we have not seen before${location ? `, near ${escapeHtml(location)}` : ""}.`,
          `${details}.`,
          "If this was you, no action is needed. If it was not, change your password in Account settings right away.",
        ],
        action: { label: "Review account security", url: `${SITE_URL}/settings` },
      };
    }
    case "site_paused": {
      // Only the reason stored on the site is used, so the email says what the
      // account has to fix instead of blaming the owner for a billing pause.
      const site = escapeHtml(cleanText(payload.site, "Your site", 120));
      return {
        subject: `${cleanText(payload.site, "Your site", 180)} was paused on AfuCloud`,
        preheader: "AfuCloud paused this site because of your plan.",
        title: "Your site was paused",
        paragraphs: [
          `${site} stopped serving because ${pauseReasonClause(payload.reason)}.`,
          "Renew or upgrade to a paid hosting plan in AfuCloud Hosting, then resume the site — it starts serving again as soon as the plan is active.",
        ],
        action: { label: "Open AfuCloud Hosting", url: `${SITE_URL}/hosting` },
      };
    }
    case "domain_expired":
      return {
        subject: `${cleanText(payload.domain, "Your domain")} has reached its expiration date`,
        preheader: "Your domain registration has reached its expiration date.",
        title: "Domain expiration date reached",
        paragraphs: [
          `${domain} has reached its registration expiration date${expires ? ` (${escapeHtml(expires)})` : ""}.`,
          "AfuCloud renewal checkout is not available yet. Open AfuCloud to review the domain status and next steps.",
        ],
        action: { label: "Review domain status", url: `${SITE_URL}/domains` },
      };
  }
}

export function renderTransactionalEmail(
  template: EmailTemplateKey,
  payload: Record<string, unknown> | null,
  recipientName: string | null,
): RenderedEmail {
  const copy = emailCopy(template, payload ?? {}, recipientName);
  const paragraphsHtml = copy.paragraphs
    .map((paragraph) => `<p style="margin:0 0 16px;font-size:15px;line-height:24px;color:#536158;">${paragraph}</p>`)
    .join("");
  const paragraphsText = copy.paragraphs.join("\n\n");
  const safeActionUrl = escapeHtml(copy.action.url);
  const html = `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:32px 16px;background:#f5f7f6;font-family:Arial,Helvetica,sans-serif;color:#16211b;">
    <span style="display:none!important;visibility:hidden;opacity:0;color:transparent;height:0;width:0;overflow:hidden;">${escapeHtml(copy.preheader)}</span>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e5ebe7;border-radius:14px;">
      <tr><td style="padding:28px 32px 12px;">
        <table role="presentation" cellspacing="0" cellpadding="0"><tr>
          <td style="padding-right:12px;vertical-align:middle;"><img src="${LOGO_URL}" width="44" height="44" alt="AfuCloud" style="display:block;border:0;width:44px;height:44px;"></td>
          <td style="vertical-align:middle;font-size:22px;line-height:28px;font-weight:700;letter-spacing:-0.4px;color:#07965B;">AfuCloud</td>
        </tr></table>
      </td></tr>
      <tr><td style="padding:12px 32px 32px;">
        <h1 style="margin:0 0 18px;font-size:24px;line-height:32px;color:#16211b;">${copy.title}</h1>
        ${paragraphsHtml}
        <p style="margin:24px 0 0;">
          <a href="${safeActionUrl}" style="display:inline-block;padding:13px 22px;border-radius:8px;background:#07965B;color:#ffffff;text-decoration:none;font-size:15px;line-height:20px;font-weight:700;">${escapeHtml(copy.action.label)}</a>
        </p>
        <p style="margin:28px 0 0;padding-top:18px;border-top:1px solid #edf1ee;font-size:12px;line-height:19px;color:#7b877f;">You received this message because you have an AfuCloud account or domain.</p>
      </td></tr>
    </table>
    <p style="max-width:560px;margin:18px auto 0;text-align:center;font-size:12px;line-height:18px;color:#89938d;">AfuCloud · Image delivery for developers</p>
  </body>
</html>`;
  const text = [
    "AfuCloud",
    "",
    decodeHtmlText(copy.title.replace(/<[^>]*>/g, "")),
    "",
    paragraphsText,
    "",
    `${copy.action.label}: ${copy.action.url}`,
    "",
    "AfuCloud · Image delivery for developers",
  ].join("\n");
  return { subject: copy.subject, html, text };
}

export async function sendTransactionalEmail(env: Env, message: EmailOutboxMessage): Promise<Response> {
  if (!env.RESEND_API_KEY) throw new Error("Transactional email is not configured.");
  const rendered = renderTransactionalEmail(
    message.template_key,
    message.payload,
    message.recipient_name,
  );
  return fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
      "Idempotency-Key": message.event_key,
      "User-Agent": "AfuCloud Worker",
    },
    body: JSON.stringify({
      from: FROM,
      to: [message.recipient_email],
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
    }),
  });
}
