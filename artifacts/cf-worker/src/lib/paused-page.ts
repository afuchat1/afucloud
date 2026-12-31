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
 * The illustration above the message: AfuCloud's own robot taking a break. It
 * is served from the dashboard, which is never paused, so every paused site
 * shows the same picture and no paused site has to carry its own copy. It is
 * drawn on white, so it sits directly on the white page with no frame.
 */
const ILLUSTRATION_URL = `${DASHBOARD_URL}/paused-illustration.webp`;
const ILLUSTRATION_WIDTH = 1440;
const ILLUSTRATION_HEIGHT = 971;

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
    ? `<a class="button button-secondary" href="mailto:${escapeHtml(email)}?subject=${encodeURIComponent("Website enquiry")}">Contact administrator</a>`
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
        --ink: #0b1210;
        --muted: #5b6560;
        --line: #e9ecea;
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
      .site-header { border-bottom: 1px solid var(--line); background: #ffffff; }
      .header-inner {
        max-width: 72rem;
        margin: 0 auto;
        padding: 0 20px;
        min-height: 60px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
      }
      .brand {
        display: inline-flex;
        align-items: center;
        gap: 9px;
        text-decoration: none;
        color: var(--ink);
      }
      .brand-mark { width: 24px; height: 24px; display: block; }
      .brand-name { font-size: 0.98rem; font-weight: 600; letter-spacing: -0.01em; }
      .status {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        margin: 0;
        color: var(--muted);
        font-size: 0.71rem;
        font-weight: 600;
        letter-spacing: 0.09em;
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
        max-width: 72rem;
        margin: 0 auto;
        padding: 52px 20px 64px;
      }
      .intro { max-width: 36rem; margin: 0 auto; text-align: center; }
      .scene { width: 100%; max-width: 19rem; margin: 0 auto 18px; }
      .scene-image { display: block; width: 100%; height: auto; }
      h1 {
        margin: 0 0 12px;
        font-size: clamp(1.5rem, 1.22rem + 1.1vw, 1.9rem);
        line-height: 1.3;
        font-weight: 600;
        letter-spacing: -0.021em;
      }
      .lede {
        margin: 0 auto;
        max-width: 32rem;
        font-size: 0.97rem;
        line-height: 1.7;
        color: var(--muted);
      }
      .choices {
        max-width: 44rem;
        margin: 44px auto 0;
        padding-top: 32px;
        border-top: 1px solid var(--line);
      }
      .choices-title {
        margin: 0 0 24px;
        text-align: center;
        font-size: 0.71rem;
        font-weight: 700;
        letter-spacing: 0.1em;
        text-transform: uppercase;
        color: var(--muted);
      }
      .options {
        display: grid;
        grid-template-columns: 1fr;
        gap: 26px;
      }
      .option {
        display: flex;
        flex-direction: column;
        gap: 9px;
      }
      .option + .option {
        padding-top: 26px;
        border-top: 1px solid var(--line);
      }
      .option-title {
        margin: 0;
        font-size: 0.97rem;
        font-weight: 600;
        letter-spacing: -0.005em;
      }
      .option-body {
        margin: 0;
        font-size: 0.92rem;
        line-height: 1.65;
        color: var(--muted);
      }
      .option .button { margin-top: 5px; align-self: flex-start; }
      .option .button + .button { margin-top: 0; }
      .button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-height: 40px;
        padding: 10px 16px;
        border-radius: 6px;
        border: 1px solid transparent;
        font-size: 0.87rem;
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
      .button-secondary {
        background: transparent;
        border-color: #d8ded9;
        color: var(--ink);
      }
      .button-secondary:hover { background: #f6f8f7; border-color: #c2ccc6; }
      .button:focus-visible { outline: 2px solid var(--brand); outline-offset: 2px; }
      footer {
        border-top: 1px solid var(--line);
        background: #ffffff;
        padding: 22px 20px;
      }
      .footer-inner {
        max-width: 72rem;
        margin: 0 auto;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 6px 16px;
      }
      .footer-powered {
        margin: 0;
        font-size: 0.8rem;
        font-weight: 600;
        color: var(--ink);
      }
      .footer-tagline {
        margin: 0;
        font-size: 0.8rem;
        color: var(--muted);
      }
      @media (min-width: 48rem) {
        .header-inner { padding: 0 32px; min-height: 64px; }
        main { padding: 48px 32px 64px; }
        .scene { max-width: 20rem; margin-bottom: 18px; }
        .choices { margin-top: 40px; padding-top: 32px; }
        .options { grid-template-columns: 1fr 1fr; gap: 0; }
        .option { padding: 0 34px; }
        .option:first-child { padding-left: 0; }
        .option:last-child { padding-right: 0; }
        .option + .option {
          padding-top: 0;
          border-top: 0;
          border-left: 1px solid var(--line);
        }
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
      <section class="intro">
        <figure class="scene">
          <img
            class="scene-image"
            src="${ILLUSTRATION_URL}"
            width="${ILLUSTRATION_WIDTH}"
            height="${ILLUSTRATION_HEIGHT}"
            alt=""
            decoding="async"
          />
        </figure>
        <h1>This website is temporarily unavailable.</h1>
        <p class="lede">The website is currently paused and cannot be accessed. We apologise for any inconvenience.</p>
      </section>
      <section class="choices" aria-labelledby="choices-title">
        <h2 class="choices-title" id="choices-title">What would you like to do?</h2>
        <div class="options">
          <article class="option">
            <h3 class="option-title">I'm a client or visitor</h3>
            <p class="option-body">If you're trying to access this website, please contact the website owner or developer for assistance.</p>
            ${contact}
          </article>
          <article class="option">
            <h3 class="option-title">I'm the website owner or developer</h3>
            <p class="option-body">If you manage this website, sign in to your AfuCloud account to review its hosting status and restore access.</p>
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
