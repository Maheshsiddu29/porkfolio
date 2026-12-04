import { liveLink, dashboardLink } from '../../build/links.js';
import { REPOSITORY } from '../../build/docs-data.js';

export const esc = (value) => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;');

/** Evidence classes. Every figure, table and number on an evidence page carries one of these. */
export const EVIDENCE = {
  conceptual: 'Conceptual',
  illustrative: 'Illustrative',
  source: 'Source-derived',
  callpath: 'Source-backed call path',
  synthetic: 'Synthetic simulation',
  replay: 'Historical replay',
  fork: 'Fork experiment',
  benchmark: 'Local gas benchmark',
  receipts: 'Public Sepolia receipts',
  snapshot: 'Sepolia snapshot',
};

export const badge = (kind) => `<span class="evidence" data-evidence="${kind}">${EVIDENCE[kind]}</span>`;

/**
 * A supplied figure. `size` is the SVG viewBox so the image reserves its space before loading. `editable` links the
 * Excalidraw source that ships beside it.
 */
export function figure({ src, alt, caption, evidence, size = [1440, 840], editable, links = [] }) {
  const downloads = [`<a href="${src}" download>SVG</a>`];
  if (editable) downloads.push(`<a href="${editable}" download>Editable source</a>`);
  return `<figure class="doc-figure">
    <a class="figure-frame" href="${src}"><img src="${src}" width="${size[0]}" height="${size[1]}" loading="lazy" decoding="async" alt="${esc(alt)}"></a>
    <figcaption>${badge(evidence)} ${caption}${links.length ? ` ${links.join(' · ')}` : ''}
      <span class="downloads">${downloads.join(' · ')}</span></figcaption></figure>`;
}

export function code(text, { title, lang = 'ts' } = {}) {
  return `<div class="code" data-lang="${lang}"><div class="code-head"><span>${esc(title ?? lang)}</span>
    <button type="button" class="copy" data-copy hidden>Copy</button></div>
    <pre tabindex="0"><code>${esc(text.trimEnd())}</code></pre></div>`;
}

export const callout = (kind, html) => `<div class="callout" data-kind="${kind}">${html}</div>`;

export const table = (head, rows, { caption, numeric = [] } = {}) => `<div class="table-wrap" tabindex="0"><table>
  ${caption ? `<caption>${caption}</caption>` : ''}
  <thead><tr>${head.map((h, i) => `<th scope="col"${numeric.includes(i) ? ' class="num"' : ''}>${h}</th>`).join('')}</tr></thead>
  <tbody>${rows.map(r => `<tr>${r.map((c, i) => i === 0 ? `<th scope="row">${c}</th>` : `<td${numeric.includes(i) ? ' class="num"' : ''}>${c}</td>`).join('')}</tr>`).join('')}</tbody>
</table></div>`;

export const ext = (href, text) => `<a href="${esc(href)}" rel="noopener">${text}</a>`;

/** The documentation sections, in reading order. `path` is the served directory. */
export const NAV = [
  { group: 'Start here', pages: [['overview', '/docs/', 'Overview'], ['app', '/docs/app/', 'Using the app']] },
  { group: 'Protocol', pages: [['protocol', '/docs/protocol/', 'How the reserve works']] },
  { group: 'Developers', pages: [['sdk', '/docs/sdk/', 'SDK guide'], ['hooks', '/docs/hooks/', 'Build a compatible hook']] },
  { group: 'Evidence', pages: [['evidence', '/docs/evidence/', 'Research and verification']] },
  { group: 'Reference', pages: [['reference', '/docs/reference/', 'Contracts, FAQ and glossary']] },
];
export const ORDER = NAV.flatMap(g => g.pages);

function menu(page, label, cls) {
  return `<nav class="${cls}" aria-label="${label}">${NAV.map(g => `<p class="menu-group">${g.group}</p><ul>${g.pages.map(([slug, path, title]) =>
    `<li><a href="${path}"${slug === page.slug ? ' aria-current="page"' : ''}>${title}</a>${slug === page.slug ? `<ul>${page.sections.map(s =>
      `<li><a href="#${s.id}">${s.title}</a></li>`).join('')}</ul>` : ''}</li>`).join('')}</ul>`).join('')}</nav>`;
}

export function renderDocsPage(page, dashboard) {
  const at = ORDER.findIndex(([slug]) => slug === page.slug);
  const prev = ORDER[at - 1];
  const next = ORDER[at + 1];
  const app = liveLink(dashboard, 'overview');
  return `<a class="skip" href="#main">Skip to content</a>
  <header class="shell site-header docs-header">
    <a href="/" class="brand" aria-label="Porkfolio home"><img src="/brand/pig.svg" width="38" height="38" alt="">Porkfolio <span class="docs-word">Docs</span></a>
    <nav class="pill-nav" aria-label="Main navigation"><a href="/">Website</a><a href="/docs/"${page.slug === 'overview' ? ' aria-current="page"' : ''}>Docs</a><a href="/docs/sdk/"${page.slug === 'sdk' ? ' aria-current="page"' : ''}>SDK</a><a href="${esc(REPOSITORY)}" rel="noopener">GitHub</a></nav>
    <div class="header-actions"><span class="network-badge" title="Ethereum Sepolia, chain ID 11155111"><i aria-hidden="true"></i>Sepolia testnet</span>
      <a class="button small pink" href="${esc(app)}">Launch app</a></div>
  </header>
  <div class="shell docs-layout">
    <details class="docs-menu-mobile"><summary>Documentation menu</summary>${menu(page, 'Documentation (compact)', 'docs-nav')}</details>
    <aside class="docs-sidebar">${menu(page, 'Documentation', 'docs-nav')}</aside>
    <main id="main" class="docs-article" tabindex="-1">
      <p class="network-badge compact"><i aria-hidden="true"></i>Ethereum Sepolia testnet · test tokens</p>
      <p class="kicker"><span aria-hidden="true"></span>${page.group}</p>
      <h1>${page.title}</h1>
      <p class="lead">${page.summary}</p>
      ${page.sections.map(s => `<section id="${s.id}" aria-labelledby="${s.id}-title"><h2 id="${s.id}-title"><a class="anchor" href="#${s.id}" aria-label="Link to ${esc(s.title)}">#</a>${s.title}</h2>${s.html}</section>`).join('')}
      <nav class="docs-pager" aria-label="Previous and next page">${prev ? `<a href="${prev[1]}"><small>Previous</small>${prev[2]}</a>` : '<span></span>'}${next ? `<a class="next" href="${next[1]}"><small>Next</small>${next[2]}</a>` : ''}</nav>
    </main>
    <aside class="docs-toc"><nav aria-label="On this page"><p class="menu-group">On this page</p><ul>${page.sections.map(s => `<li><a href="#${s.id}">${s.title}</a></li>`).join('')}</ul></nav></aside>
  </div>
  <footer class="shell docs-footer"><p>Porkfolio is a hackathon prototype on Ethereum Sepolia with test tokens. It is not audited for production use.</p>
    <nav aria-label="Footer"><a href="/">Website</a><a href="/docs/">Docs</a><a href="${esc(app)}">Live app</a><a href="${esc(dashboardLink(dashboard))}">Research replay</a><a href="${esc(REPOSITORY)}" rel="noopener">GitHub</a></nav></footer>`;
}
