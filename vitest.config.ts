import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'shared',
          root: './packages/shared',
          include: ['test/**/*.test.ts'],
          environment: 'node',
        },
      },
      {
        test: {
          name: 'mobile',
          root: './apps/mobile',
          include: ['test/**/*.test.ts'],
          environment: 'node',
        },
      },
      {
        test: {
          name: 'supabase',
          root: './supabase',
          include: ['tests/**/*.test.ts'],
          environment: 'node',
          testTimeout: 60_000,
          hookTimeout: 60_000,
        },
      },
      {
        test: {
          name: 'loan-desk',
          root: './apps/loan-desk',
          include: ['test/**/*.test.ts'],
          environment: 'node',
        },
      },
      {
        // Cross-package acceptance suites (device DB + PGlite server + engines).
        test: {
          name: 'acceptance',
          root: './tests',
          include: ['**/*.test.ts'],
          environment: 'node',
          testTimeout: 60_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
