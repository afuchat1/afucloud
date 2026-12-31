/**
 * The one page every paused AfuCloud-hosted website answers with.
 *
 * A site can stop serving for two reasons: its owner paused it, or AfuCloud
 * paused it because the hosting plan no longer pays for it (an expired plan, a
 * downgrade, or more sites than the plan covers). Visitors see this page in
 * every one of those cases, and the page says the same thing every time: the
 * site is paused and temporarily unavailable. It never says who paused it, or
 * why — the reason stays in `hosting_projects.pause_reason`, where the dashboard
 * reads it.
 *
 * The page is a single template, rendered once per pause by the code that
 * replaces the site with it (see `hosting-pause.ts`), so every paused site on
 * AfuCloud shares one implementation.
 *
 * It opens on the AfuCloud illustration — a robot holding a pause button — then
 * a warning, the message, and the two things a visitor can actually do: contact
 * whoever runs the site (the owner's sign-up address, when known) or, as the
 * owner, sign in to AfuCloud and land on the site's own hosting panel to restore
 * it. The layout is flat: no cards, no rules, only type, space and the
 * illustration. AfuCloud branding lives in the footer so nothing competes with
 * the illustration. The palette follows the reader's light or dark setting.
 */

import type { PagesFile } from "./pages-upload-form";

export type PausedPageOptions = {
  /** The site owner's sign-up email, offered as the contact when it is known. */
  contactEmail?: string | null;
  /** The site, so its owner lands on that site after signing in. */
  projectId?: string | null;
};

/** Where AfuCloud's dashboard and sign-in live. */
const DASHBOARD_URL = "https://cloud.afuchat.com";

/**
 * The illustration above the message: AfuCloud's robot holding a pause button.
 * It is served from the dashboard, which is never paused, so every paused site
 * shows the same picture and no paused site has to carry its own copy. Its
 * clouds are feathered away to nothing, so it has no edges and sits on the page
 * as part of the background rather than as a picture.
 */
const ILLUSTRATION_URL = `${DASHBOARD_URL}/paused-illustration-v4.webp`;
const ILLUSTRATION_WIDTH = 1400;
const ILLUSTRATION_HEIGHT = 1340;

const LOGO_MARK = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" fill="none" class="brand-mark" aria-hidden="true">
          <path d="M32 100C17 100 8 89 8 75C8 62 18 52 31 50C34 31 49 19 66 19C83 19 96 30 100 46C113 49 121 59 121 73C121 89 110 100 94 100H32Z" fill="#07965B"/>
          <g stroke="#FFFFFF" stroke-width="5" stroke-linecap="round"><path d="M45 72L64 54L83 72"/></g>
          <g fill="#FFFFFF"><circle cx="45" cy="75" r="9"/><circle cx="64" cy="51" r="9"/><circle cx="83" cy="75" r="9"/></g>
        </svg>`;

const WARNING_ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="warning-icon" aria-hidden="true">
            <path d="M12 3.4 2.9 19.1A1.7 1.7 0 0 0 4.4 21.6h15.2a1.7 1.7 0 0 0 1.5-2.5Z" />
            <path d="M12 9.2v4.6" />
            <path d="M12 17.3h.01" />
          </svg>`;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** The contact address, only when it really is one, so no broken link ships. */
function contactAddress(value?: string | null): string | null {
  const email = typeof value === "string" ? value.trim() : "";
  return /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/.test(email) ? email : null;
}

/**
 * The dashboard sign-in, carrying the site so the owner lands on its hosting
 * panel once signed in. Without a site it is still a working sign-in.
 */
function manageUrl(projectId?: string | null): string {
  const id = typeof projectId === "string" ? projectId.trim() : "";
  if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) return `${DASHBOARD_URL}/login`;
  const returnTo = `/hosting?project=${encodeURIComponent(id)}`;
  return `${DASHBOARD_URL}/login?returnTo=${encodeURIComponent(returnTo)}`;
}

/** The page every address of a paused site answers with. */
export function pausedSiteHtml(options: PausedPageOptions = {}): string {
  const email = contactAddress(options.contactEmail);
  const contact = email
    ? `<a class="link" href="mailto:${escapeHtml(email)}?subject=${encodeURIComponent("Website enquiry")}">Contact administrator</a>`
    : "";

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex, nofollow" />
    <meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)" />
    <meta name="theme-color" content="#0b0f0d" media="(prefers-color-scheme: dark)" />
    <title>Website paused · AfuCloud</title>
    <style>
      :root {
        color-scheme: light dark;
        --brand: #07965b;
        --brand-strong: #067a4a;
        --brand-ink: #ffffff;
        --ink: #0a0f0d;
        --muted: #55605a;
        --warn: #b45309;
        --page: #ffffff;
        --glow: rgba(7, 150, 91, 0.12);
        --faint: #9aa5a0;
      }
      @media (prefers-color-scheme: dark) {
        :root {
          --brand: #2fbf87;
          --brand-strong: #28a976;
          --brand-ink: #06231a;
          --ink: #f2f6f3;
          --muted: #a5b2ab;
          --warn: #f5b458;
          --page: #0b0f0d;
          --glow: rgba(47, 191, 135, 0.16);
          --faint: #74827b;
        }
      }
      * { box-sizing: border-box; }
      html { -webkit-text-size-adjust: 100%; }
      body {
        margin: 0;
        min-height: 100vh;
        display: flex;
        flex-direction: column;
        background: var(--page);
        color: var(--ink);
        font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
        font-size: 16px;
        line-height: 1.6;
        -webkit-font-smoothing: antialiased;
      }
      a { color: inherit; }
      main {
        flex: 1;
        width: 100%;
        max-width: 78rem;
        margin: 0 auto;
        padding: 20px 20px 60px;
        background: radial-gradient(52rem 30rem at 50% 0%, var(--glow) 0%, rgba(0, 0, 0, 0) 70%);
      }
      .hero { text-align: center; }
      .hero-art {
        margin: 0 auto;
        display: flex;
        justify-content: center;
      }
      .hero-art-image {
        display: block;
        width: 100%;
        max-width: 21rem;
        height: auto;
      }
      .warning {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        margin: 10px 0 18px;
        font-size: 0.8rem;
        font-weight: 800;
        letter-spacing: 0.14em;
        text-transform: uppercase;
        color: var(--warn);
      }
      .warning-icon { width: 19px; height: 19px; flex: none; }
      h1 {
        margin: 0 auto 20px;
        max-width: 16ch;
        font-size: clamp(2.4rem, 1.55rem + 3.6vw, 4.1rem);
        line-height: 1.04;
        font-weight: 800;
        letter-spacing: -0.042em;
      }
      .lede {
        margin: 0 auto;
        max-width: 34rem;
        font-size: clamp(1.06rem, 0.99rem + 0.36vw, 1.3rem);
        line-height: 1.6;
        font-weight: 450;
        color: var(--muted);
      }
      .details {
        max-width: 54rem;
        margin: 52px auto 0;
      }
      .details-title {
        margin: 0 0 30px;
        text-align: center;
        font-size: 0.82rem;
        font-weight: 800;
        letter-spacing: 0.14em;
        text-transform: uppercase;
        color: var(--faint);
      }
      .columns {
        display: grid;
        grid-template-columns: 1fr;
        gap: 40px;
      }
      .column {
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .column-title {
        margin: 0;
        font-size: clamp(1.15rem, 1.08rem + 0.3vw, 1.32rem);
        font-weight: 700;
        letter-spacing: -0.022em;
      }
      .column-body {
        margin: 0;
        font-size: 1.02rem;
        line-height: 1.65;
        color: var(--muted);
      }
      .column .button, .column .link { margin-top: 8px; align-self: flex-start; }
      .link {
        display: inline-block;
        font-size: 1rem;
        font-weight: 700;
        color: var(--brand);
        text-decoration: underline;
        text-decoration-thickness: 2px;
        text-underline-offset: 4px;
        transition: opacity 120ms ease;
      }
      .link:hover { opacity: 0.75; }
      .button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-height: 50px;
        padding: 14px 22px;
        border-radius: 10px;
        border: 0;
        font-size: 0.98rem;
        font-weight: 700;
        line-height: 1.2;
        text-decoration: none;
        text-align: center;
        transition: background-color 120ms ease;
      }
      .button-primary { background: var(--brand); color: var(--brand-ink); }
      .button-primary:hover { background: var(--brand-strong); }
      .link:focus-visible, .button:focus-visible, .footer-brand:focus-visible {
        outline: 3px solid var(--brand);
        outline-offset: 3px;
      }
      footer { padding: 26px 20px 34px; }
      .footer-inner {
        max-width: 78rem;
        margin: 0 auto;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 10px;
        text-align: center;
      }
      .footer-brand {
        display: inline-flex;
        align-items: center;
        gap: 9px;
        text-decoration: none;
        color: var(--ink);
      }
      .brand-mark { width: 26px; height: 26px; display: block; }
      .footer-name { margin: 0; font-size: 1rem; font-weight: 700; letter-spacing: -0.015em; }
      .footer-tagline { margin: 0; font-size: 0.88rem; color: var(--muted); }
      .footer-powered { margin: 0; font-size: 0.82rem; color: var(--faint); }
      /* Entrance: the illustration settles in first, then each line of the page
         rises a beat after the one above it. Once only, and never for a reader
         who has asked their system to reduce motion. */
      @keyframes page-rise {
        from { opacity: 0; transform: translateY(16px); }
        to { opacity: 1; transform: none; }
      }
      @keyframes art-arrive {
        from { opacity: 0; transform: translateY(22px) scale(0.975); }
        to { opacity: 1; transform: none; }
      }
      .hero-art { animation: art-arrive 820ms cubic-bezier(0.16, 0.84, 0.3, 1) both; }
      .warning { animation: page-rise 620ms cubic-bezier(0.16, 0.84, 0.3, 1) 130ms both; }
      h1 { animation: page-rise 680ms cubic-bezier(0.16, 0.84, 0.3, 1) 210ms both; }
      .lede { animation: page-rise 680ms cubic-bezier(0.16, 0.84, 0.3, 1) 300ms both; }
      .details-title { animation: page-rise 620ms cubic-bezier(0.16, 0.84, 0.3, 1) 380ms both; }
      .column:nth-child(1) { animation: page-rise 660ms cubic-bezier(0.16, 0.84, 0.3, 1) 450ms both; }
      .column:nth-child(2) { animation: page-rise 660ms cubic-bezier(0.16, 0.84, 0.3, 1) 530ms both; }
      footer { animation: page-rise 660ms cubic-bezier(0.16, 0.84, 0.3, 1) 620ms both; }
      @media (prefers-reduced-motion: reduce) {
        .hero-art, .warning, h1, .lede, .details-title, .column, footer { animation: none; }
      }
      @media (min-width: 52rem) {
        main {
          padding: 34px 40px 76px;
          background: radial-gradient(70rem 36rem at 50% 0%, var(--glow) 0%, rgba(0, 0, 0, 0) 66%);
        }
        .hero-art-image { max-width: 30rem; }
        .details { margin-top: 64px; }
        .columns { grid-template-columns: 1fr 1fr; gap: 56px; }
        footer { padding: 30px 40px 38px; }
        .footer-inner {
          flex-direction: row;
          justify-content: space-between;
          text-align: left;
        }
        .footer-tagline { flex: 1; padding-left: 14px; }
      }
    </style>
  </head>
  <body>
    <main>
      <section class="hero">
        <figure class="hero-art">
          <img
            class="hero-art-image"
            src="${ILLUSTRATION_URL}"
            width="${ILLUSTRATION_WIDTH}"
            height="${ILLUSTRATION_HEIGHT}"
            alt=""
            decoding="async"
          />
        </figure>
        <p class="warning">
          ${WARNING_ICON}
          <span>Website paused</span>
        </p>
        <h1>This website is temporarily unavailable.</h1>
        <p class="lede">The website is currently paused and cannot be accessed. We apologise for any inconvenience.</p>
      </section>
      <section class="details" aria-labelledby="details-title">
        <h2 class="details-title" id="details-title">What would you like to do?</h2>
        <div class="columns">
          <article class="column">
            <h3 class="column-title">I'm a client or visitor</h3>
            <p class="column-body">If you're trying to access this website, please contact the website owner or developer for assistance.</p>
            ${contact}
          </article>
          <article class="column">
            <h3 class="column-title">I'm the website owner or developer</h3>
            <p class="column-body">If you manage this website, sign in to your AfuCloud account to review its hosting status and restore access.</p>
            <a class="button button-primary" href="${escapeHtml(manageUrl(options.projectId))}">Manage website on AfuCloud</a>
          </article>
        </div>
      </section>
    </main>
    <footer>
      <div class="footer-inner">
        <a class="footer-brand" href="${DASHBOARD_URL}/" aria-label="AfuCloud">
          ${LOGO_MARK}
          <span class="footer-name">AfuCloud</span>
        </a>
        <p class="footer-tagline">Reliable infrastructure for the web.</p>
        <p class="footer-powered">Powered by AfuCloud</p>
      </div>
    </footer>
  </body>
</html>
`;
}

/**
 * Files published into a paused site. `_headers` keeps search engines off the
 * page even where the response status cannot say so.
 */
export function pausedSiteFiles(options: PausedPageOptions = {}): PagesFile[] {
  return [
    { path: "index.html", content: new TextEncoder().encode(pausedSiteHtml(options)) },
    {
      path: "_headers",
      content: new TextEncoder().encode("/*\n  X-Robots-Tag: noindex, nofollow\n  Cache-Control: no-store\n"),
    },
  ];
}

/**
 * Stamped on the deployment that carries the paused page, so a resume can tell
 * the paused page apart from the site it replaced and never roll back to it.
 */
export const PAUSED_PAGE_DEPLOYMENT_MESSAGE = "AfuCloud: paused website page";

/** The status a paused site answers with: temporarily unavailable, not gone. */
export const PAUSED_PAGE_STATUS = 503;

/** How long a visitor is told to wait before asking again, in seconds. */
export const PAUSED_PAGE_RETRY_AFTER = "3600";
