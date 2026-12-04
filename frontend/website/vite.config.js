import { defineConfig, loadEnv } from 'vite';
import { resolveDashboardUrl } from './build/links.js';
import { readRecording } from './build/recording.js';
import { renderPage } from './src/components.js';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'DASHBOARD_');
  const dashboard = resolveDashboardUrl(env.DASHBOARD_URL, process.env.VERCEL === '1');
  return {
    plugins: [{
      name: 'porkfolio-static-page',
      transformIndexHtml: { order: 'pre', handler(html) {
        return html.replace('<!-- website -->', () => renderPage(readRecording(), dashboard));
      } },
    }],
  };
});
