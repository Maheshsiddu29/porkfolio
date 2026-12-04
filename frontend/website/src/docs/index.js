import { readDocsData } from '../../build/docs-data.js';
import { ORDER, renderDocsPage } from './layout.js';
import { app, overview, protocol } from './pages-core.js';
import { hooks, sdk } from './pages-dev.js';
import { evidence, reference } from './pages-evidence.js';

const BUILDERS = { overview, app, protocol, sdk, hooks, evidence, reference };
export const DOCS_SLUGS = ORDER.map(([slug]) => slug);
export const docsPath = (slug) => ORDER.find(([s]) => s === slug)[1];

/** Every documentation page as { slug, title, summary, html }, rendered from the same build-time data. */
export function renderDocs(dashboard, data = readDocsData()) {
  return DOCS_SLUGS.map(slug => {
    const page = BUILDERS[slug](data, dashboard);
    return { slug, title: page.title, summary: page.summary, html: renderDocsPage(page, dashboard) };
  });
}
