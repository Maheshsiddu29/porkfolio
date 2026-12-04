import js from '@eslint/js';
export default [
  { ignores: ['dist/**', 'node_modules/**'] },
  js.configs.recommended,
  { files: ['**/*.js'], languageOptions: { globals: { URL: 'readonly', process: 'readonly' } } },
  { files: ['src/motion.js'], languageOptions: { globals: { document: 'readonly' } } },
  { files: ['src/docs/client.js'], languageOptions: { globals: { document: 'readonly', navigator: 'readonly', setTimeout: 'readonly' } } },
];
