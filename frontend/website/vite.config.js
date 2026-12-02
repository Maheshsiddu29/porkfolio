import { defineConfig, loadEnv } from 'vite';
import { readRecording } from './build/recording.js';
import { renderPage } from './src/components.js';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'DASHBOARD_');
  const dashboard = env.DASHBOARD_URL || 'http://127.0.0.1:8764/';
  return {
    plugins: [{
      name: 'porkfolio-static-page',
      transformIndexHtml: { order: 'pre', handler(html) {
        return html.replace('<!-- website -->', () => renderPage(readRecording(), dashboard));
      } },
    }],
  };
});
