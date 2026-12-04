import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import { resolveDashboardUrl } from './build/links.js';
import { readRecording } from './build/recording.js';
import { renderPage } from './src/components.js';
import { DOCS_SLUGS, docsPath, renderDocs } from './src/docs/index.js';
import { esc } from './src/docs/layout.js';

const entry = (path) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'DASHBOARD_');
  const dashboard = resolveDashboardUrl(env.DASHBOARD_URL, process.env.VERCEL === '1');
  let docs;
  return {
    plugins: [{
      name: 'porkfolio-static-page',
      transformIndexHtml: { order: 'pre', handler(html) {
        const slug = html.match(/<body data-docs="(\w+)">/)?.[1];
        if (!slug) return html.replace('<!-- website -->', () => renderPage(readRecording(), dashboard));
        // Rendered once per build or dev-server request so every page uses the same manifests and example sources.
        docs = docs && process.env.NODE_ENV === 'production' ? docs : renderDocs(dashboard);
        const page = docs.find(p => p.slug === slug);
        if (!page) throw new Error(`Unknown documentation page: ${slug}`);
        const title = page.slug === 'overview' ? 'Porkfolio documentation' : `${page.title} · Porkfolio docs`;
        return html.replace('<!-- docs-title -->', () => esc(title))
          .replace('<!-- docs-description -->', () => esc(page.summary.replace(/<[^>]+>/g, '')))
          .replace('<!-- docs -->', () => page.html);
      } },
    }],
    build: {
      rollupOptions: {
        input: { main: entry('./index.html'),
          ...Object.fromEntries(DOCS_SLUGS.map(slug => [`docs-${slug}`, entry(`.${docsPath(slug)}index.html`)])) },
      },
    },
  };
});
