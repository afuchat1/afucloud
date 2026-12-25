#!/usr/bin/env node
/**
 * A statically exported site cannot answer /robots.txt or /sitemap.xml from a
 * page, so this writes them as plain files into the export directory after
 * `next build`. Skipped for server builds, which have no `out/`.
 */
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const outDir = join(root, 'out');

if (!existsSync(outDir)) {
  console.log('write-static-seo: no out/ directory, skipping');
  process.exit(0);
}

const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || 'https://cloud.afuchat.com').replace(/\/+$/, '');
const publicPaths = ['/', '/docs', '/roadmap', '/branding'];

const robots = [
  'User-agent: *',
  'Allow: /',
  'Disallow: /dashboard',
  'Disallow: /projects/',
  'Disallow: /analytics',
  'Disallow: /activity',
  'Disallow: /tokens',
  'Disallow: /domains/',
  'Disallow: /settings',
  'Disallow: /storage',
  `Sitemap: ${siteUrl}/sitemap.xml`,
  '',
].join('\n');

const urls = publicPaths
  .map((path) => `<url><loc>${new URL(path, siteUrl).toString()}</loc></url>`)
  .join('');
const sitemap = `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>`;

await writeFile(join(outDir, 'robots.txt'), robots, 'utf8');
await writeFile(join(outDir, 'sitemap.xml'), sitemap, 'utf8');
console.log('write-static-seo: wrote robots.txt and sitemap.xml into out/');
