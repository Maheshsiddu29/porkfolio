import { cpSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
export default defineConfig({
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
});
