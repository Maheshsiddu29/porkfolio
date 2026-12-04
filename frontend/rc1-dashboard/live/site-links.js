// Links from the live app to the public website and its documentation.
const LOCAL_WEBSITE = 'http://127.0.0.1:4175/';

/**
 * Build-time origin of the public website. A local build links to the website's preview server. A hosted build
 * (`VERCEL=1`) links only when WEBSITE_URL is set; without it the links are omitted rather than pointing at a loopback
 * address. The value must be an HTTP(S) URL without credentials.
 */
export function resolveWebsiteUrl(configured, hosted = false) {
  const value = configured || (hosted ? null : LOCAL_WEBSITE);
  if (value === null) return null;
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('WEBSITE_URL must be an HTTP(S) URL without credentials');
  }
  url.search = '';
  url.hash = '';
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url.href;
}

/** Header and footer links for a resolved website origin, or none. */
export function siteLinks(website) {
  if (!website) return [];
  return [['Docs', new URL('docs/', website).href], ['Developers', new URL('docs/sdk/', website).href], ['Website', website]];
}
