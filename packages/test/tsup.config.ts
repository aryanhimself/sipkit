import { defineConfig } from 'tsup';

export default defineConfig([
  // Node: the library and the CLI.
  {
    entry: { index: 'src/index.ts', cli: 'src/cli.ts' },
    format: ['esm'],
    dts: { entry: { index: 'src/index.ts' } },
    sourcemap: true,
    clean: true,
    target: 'node18',
    platform: 'node',
    external: ['playwright-core', 'yaml'],
  },
  // Browser: the runtime page, with sipkit-core and SIP.js bundled in.
  {
    entry: { 'runtime.iife': 'src/browser/runtime.ts' },
    format: ['iife'],
    outExtension: () => ({ js: '.js' }),
    sourcemap: false,
    clean: false,
    target: 'es2022',
    platform: 'browser',
    noExternal: [/.*/],
    minify: true,
  },
]);
