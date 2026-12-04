import { loadEnv } from 'vite'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: ['test/unit/**/*.test.ts'],
          environment: 'node',
        },
      },
      {
        test: {
          name: 'integration',
          include: ['test/integration/**/*.test.ts'],
          environment: 'node',
          // Reads SAPI_* from .env / .env.local (never committed).
          env: loadEnv('test', process.cwd(), 'SAPI_'),
          testTimeout: 60_000,
          fileParallelism: false,
        },
      },
    ],
  },
})
