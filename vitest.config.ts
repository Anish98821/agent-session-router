import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const webuiSrc = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'webui/src');

export default defineConfig({
  // Mirrors vite.config.ts, so components that print the version render in tests.
  define: { __APP_VERSION__: JSON.stringify('0.0.0-test') },
  // The webui component tests import through the same `@/` alias the app uses,
  // so it has to be declared here too — vitest does not read vite.config.ts's
  // resolve settings when it has its own config file.
  resolve: {
    alias: { '@': webuiSrc },
  },
  test: {
    // .tsx here is the webui component tests; JSX is transformed by vitest's
    // built-in oxc pipeline with no extra configuration.
    include: ['test/unit/**/*.test.ts', 'test/unit/**/*.test.tsx'],
    // Default stays `node` — the server tests are the bulk and are faster for
    // it. The webui tests opt into a DOM per-file with a
    // `// @vitest-environment jsdom` docblock.
    environment: 'node',
    // Stylesheets are not part of what these tests assert, and processing
    // Tailwind for every run would be pure cost.
    css: false,
  },
});
