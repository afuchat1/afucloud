/**
 * The one page every paused AfuCloud-hosted website answers with.
 *
 * A site can stop serving for two reasons: its owner paused it, or AfuCloud
 * paused it because the hosting plan no longer pays for it (an expired plan, a
 * downgrade, or more sites than the plan covers). Visitors see this page in
 * every one of those cases, and the page says the same thing every time: the
 * site is temporarily unavailable. It never says who paused it, or why — the
 * reason stays in `hosting_projects.pause_reason`, where the dashboard reads it.
 *
 * The page is a single template, rendered once per pause by the code that
 * replaces the site with it (see `hosting-pause.ts`), so every paused site on
 * AfuCloud shares one implementation.
 *
 * It offers the two things a visitor can actually do: contact whoever runs the
 * site (the owner's sign-up address, when known) or, as the owner, sign in to
 * AfuCloud and land on the site's own hosting panel to restore it.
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
 * The illustration beside the message: AfuCloud's own robot taking a break. It
 * is served from the dashboard, which is never paused, so every paused site
 * shows the same picture and no paused site has to carry its own copy. Its
 * clouds are feathered away to nothing, so it has no edges and sits on the page
 * as part of the background rather than as a picture.
 */
const ILLUSTRATION_URL = `${DASHBOARD_URL}/paused-illustration-v2.webp`;
const ILLUSTRATION_WIDTH = 1100;
const ILLUSTRATION_HEIGHT = 959;

const LOGO_MARK = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" fill="none" class="brand-mark" aria-hidden="true">
          <path d="M32 100C17 100 8 89 8 75C8 62 18 52 31 50C34 31 49 19 66 19C83 19 96 30 100 46C113 49 121 59 121 73C121 89 110 100 94 100H32Z" fill="#07965B"/>
          <g stroke="#FFFFFF" stroke-width="5" stroke-linecap="round"><path d="M45 72L64 54L83 72"/></g>
          <g fill="#FFFFFF"><circle cx="45" cy="75" r="9"/><circle cx="64" cy="51" r="9"/><circle cx="83" cy="75" r="9"/></g>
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
    <meta name="theme-color" content="#ffffff" />
    <title>Website temporarily unavailable · AfuCloud</title>
    <style>
      :root {
        color-scheme: light;
        --brand: #07965b;
        --brand-strong: #067a4a;
        --ink: #0a0f0d;
        --muted: #5c6661;
        --line: #e8ebe9;
      }
      * { box-sizing: border-box; }
      html { -webkit-text-size-adjust: 100%; }
      body {
        margin: 0;
        min-height: 100vh;
        display: flex;
        flex-direction: column;
        background: #ffffff;
        color: var(--ink);
        font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
        font-size: 16px;
        line-height: 1.6;
        -webkit-font-smoothing: antialiased;
      }
      a { color: inherit; }
      .site-header { border-bottom: 1px solid var(--line); }
      .header-inner {
        max-width: 76rem;
        margin: 0 auto;
        padding: 0 24px;
        min-height: 66px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
      }
      .brand {
        display: inline-flex;
        align-items: center;
        gap: 10px;
        text-decoration: none;
        color: var(--ink);
      }
      .brand-mark { width: 26px; height: 26px; display: block; }
      .brand-name { font-size: 1rem; font-weight: 600; letter-spacing: -0.012em; }
      .status {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        margin: 0;
        color: var(--muted);
        font-size: 0.7rem;
        font-weight: 600;
        letter-spacing: 0.1em;
        text-transform: uppercase;
        white-space: nowrap;
      }
      .status-dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: #a4aeaa;
        flex: none;
      }
      main {
        flex: 1;
        width: 100%;
        max-width: 76rem;
        margin: 0 auto;
        padding: 32px 24px 64px;
        background: radial-gradient(52rem 26rem at 76% 4%, #eef7f2 0%, rgba(255, 255, 255, 0) 68%);
      }
      .hero {
        display: grid;
        grid-template-columns: 1fr;
        gap: 24px;
        align-items: center;
      }
      .hero-art {
        position: relative;
        order: -1;
        margin: 0;
        display: flex;
        justify-content: center;
      }
      .hero-art-image {
        display: block;
        width: 100%;
        max-width: 17rem;
        height: auto;
      }
      .eyebrow {
        margin: 0 0 14px;
        font-size: 0.7rem;
        font-weight: 700;
        letter-spacing: 0.12em;
        text-transform: uppercase;
        color: var(--brand);
      }
      h1 {
        margin: 0 0 16px;
        max-width: 22ch;
        font-size: clamp(1.8rem, 1.35rem + 2.1vw, 2.8rem);
        line-height: 1.14;
        font-weight: 600;
        letter-spacing: -0.032em;
      }
      .lede {
        margin: 0;
        max-width: 34rem;
        font-size: 1rem;
        line-height: 1.7;
        color: var(--muted);
      }
      .details {
        margin-top: 44px;
        padding-top: 30px;
        border-top: 1px solid var(--line);
      }
      .details-title {
        margin: 0 0 22px;
        font-size: 0.7rem;
        font-weight: 700;
        letter-spacing: 0.12em;
        text-transform: uppercase;
        color: var(--muted);
      }
      .columns {
        display: grid;
        grid-template-columns: 1fr;
        gap: 26px;
      }
      .column {
        display: flex;
        flex-direction: column;
        gap: 9px;
      }
      .column + .column {
        padding-top: 26px;
        border-top: 1px solid var(--line);
      }
      .column-index {
        margin: 0;
        font-size: 0.7rem;
        font-weight: 700;
        letter-spacing: 0.1em;
        color: #a4aeaa;
        font-variant-numeric: tabular-nums;
      }
      .column-title {
        margin: 0;
        font-size: 1rem;
        font-weight: 600;
        letter-spacing: -0.012em;
      }
      .column-body {
        margin: 0;
        font-size: 0.93rem;
        line-height: 1.65;
        color: var(--muted);
      }
      .column .button, .column .link { margin-top: 6px; align-self: flex-start; }
      .link {
        display: inline-block;
        padding-bottom: 2px;
        font-size: 0.9rem;
        font-weight: 600;
        color: var(--brand);
        text-decoration: none;
        border-bottom: 1px solid rgba(7, 150, 91, 0.35);
        transition: border-color 120ms ease;
      }
      .link:hover { border-bottom-color: var(--brand); }
      .button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-height: 42px;
        padding: 11px 18px;
        border-radius: 8px;
        border: 1px solid transparent;
        font-size: 0.88rem;
        font-weight: 600;
        line-height: 1.2;
        text-decoration: none;
        text-align: center;
        transition: background-color 120ms ease, border-color 120ms ease;
      }
      .button-primary {
        background: var(--brand);
        border-color: var(--brand);
        color: #ffffff;
      }
      .button-primary:hover { background: var(--brand-strong); border-color: var(--brand-strong); }
      .link:focus-visible, .button:focus-visible { outline: 2px solid var(--brand); outline-offset: 3px; }
      footer {
        border-top: 1px solid var(--line);
        padding: 20px 24px;
      }
      .footer-inner {
        max-width: 76rem;
        margin: 0 auto;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 6px 16px;
      }
      .footer-powered { margin: 0; font-size: 0.8rem; font-weight: 600; }
      .footer-tagline { margin: 0; font-size: 0.8rem; color: var(--muted); }
      @media (min-width: 52rem) {
        .header-inner { padding: 0 40px; }
        main {
          padding: 56px 40px 88px;
          background: radial-gradient(64rem 30rem at 78% 0%, #eef7f2 0%, rgba(255, 255, 255, 0) 62%);
        }
        .hero { grid-template-columns: minmax(0, 1fr) minmax(0, 23rem); gap: 56px; }
        .hero-art { order: 0; }
        .hero-art-image { max-width: 100%; }
        .details { margin-top: 60px; padding-top: 36px; }
        .columns { grid-template-columns: 1fr 1fr; gap: 0; }
        .column { padding: 0 40px; }
        .column:first-child { padding-left: 0; }
        .column:last-child { padding-right: 0; }
        .column + .column {
          padding-top: 0;
          border-top: 0;
          border-left: 1px solid var(--line);
        }
        footer { padding: 22px 40px; }
      }
    </style>
  </head>
  <body>
    <header class="site-header">
      <div class="header-inner">
        <a class="brand" href="${DASHBOARD_URL}/" aria-label="AfuCloud">
          ${LOGO_MARK}
          <span class="brand-name">AfuCloud</span>
        </a>
        <p class="status"><span class="status-dot" aria-hidden="true"></span>Website paused</p>
      </div>
    </header>
    <main>
      <section class="hero">
        <div class="hero-copy">
          <p class="eyebrow">Service notice</p>
          <h1>This website is temporarily unavailable.</h1>
          <p class="lede">The website is currently paused and cannot be accessed. We apologise for any inconvenience.</p>
        </div>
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
      </section>
      <section class="details" aria-labelledby="details-title">
        <h2 class="details-title" id="details-title">What would you like to do?</h2>
        <div class="columns">
          <article class="column">
            <p class="column-index">01</p>
            <h3 class="column-title">I'm a client or visitor</h3>
            <p class="column-body">If you're trying to access this website, please contact the website owner or developer for assistance.</p>
            ${contact}
          </article>
          <article class="column">
            <p class="column-index">02</p>
            <h3 class="column-title">I'm the website owner or developer</h3>
            <p class="column-body">If you manage this website, sign in to your AfuCloud account to review its hosting status and restore access.</p>
            <a class="button button-primary" href="${escapeHtml(manageUrl(options.projectId))}">Manage website on AfuCloud</a>
          </article>
        </div>
      </section>
    </main>
    <footer>
      <div class="footer-inner">
        <p class="footer-powered">Powered by AfuCloud</p>
        <p class="footer-tagline">Reliable infrastructure for the web.</p>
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

/** The status a paused site answers with: temporarily unavailable, not gone. */
export const PAUSED_PAGE_STATUS = 503;

/** How long a visitor is told to wait before asking again, in seconds. */
export const PAUSED_PAGE_RETRY_AFTER = "3600";
