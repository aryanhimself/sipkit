import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    // Test against the packages' sources, so CI does not need them built first.
    alias: [
      { find: /^sipkit-core\/remote$/, replacement: r('../../packages/core/src/remote/index.ts') },
      { find: /^sipkit-core\/testing$/, replacement: r('../../packages/core/src/testing/index.ts') },
      { find: /^sipkit-core$/, replacement: r('../../packages/core/src/index.ts') },
      { find: /^sipkit-react\/testing$/, replacement: r('../../packages/react/src/testing/index.ts') },
      { find: /^sipkit-react$/, replacement: r('../../packages/react/src/index.ts') },
      { find: /^sipkit-noise$/, replacement: r('../../packages/noise/src/index.ts') },
    ],
  },
  test: { environment: 'happy-dom', include: ['src/**/*.test.ts'] },
});
