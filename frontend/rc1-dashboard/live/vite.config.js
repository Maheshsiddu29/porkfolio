import { cpSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import { resolveWebsiteUrl } from './site-links.js';

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
export default defineConfig(({ mode }) => ({
  // The public website origin is read only at build time; it is not a VITE_ variable.
  define: { __PORKFOLIO_WEBSITE__: JSON.stringify(resolveWebsiteUrl(
    loadEnv(mode, path('./'), 'WEBSITE_').WEBSITE_URL, process.env.VERCEL === '1')) },
  root: path('../'),
  base: './',
  server: { fs: { allow: [path('../../../')] } },
  plugins: [{
    name: 'recorded-replay-data',
    writeBundle({ dir }) {
      cpSync(path('../data'), `${dir}/data`, { recursive: true });
    },
  }],
  build: {
    outDir: path('./dist'),
    rollupOptions: { input: { replay: path('../index.html'), live: path('./index.html') } },
  },
}));
