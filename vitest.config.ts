import { defineConfig } from 'vitest/config'

export default defineConfig({
  // `~/` and `@convex/` from tsconfig.json, as in the app.
  resolve: { tsconfigPaths: true },
  test: {
    environment: 'edge-runtime',
    // A deployment always sets it, and Convex Auth signs its tokens for it.
    env: { CONVEX_CLOUD_URL: 'https://some-deployment.convex.cloud' },
    server: { deps: { inline: ['convex-test'] } },
  },
})
