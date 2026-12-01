#!/usr/bin/env node
/** `sipkit-test` command-line entry. */

import { readFileSync } from 'node:fs';
import { main } from './cli/main';

function version(): string {
  // src/cli.ts and dist/cli.js both sit one folder below package.json.
  try {
    return (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: string }).version ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

main(process.argv.slice(2), { version: version() }).then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    process.stderr.write(`sipkit-test: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
    process.exitCode = 1;
  },
);
