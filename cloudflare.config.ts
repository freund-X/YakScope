import { bindings, defineConfig } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'yakscope',
    compatibilityDate: '2026-12-25',
    entrypoint: './worker/index.ts',
    workersDev: true,
    domains: ['yakscope.com', 'www.yakscope.com'],
    observability: {
      enabled: true,
      logs: { enabled: true },
      traces: { enabled: true },
    },
    assets: {
      runWorkerFirst: ['/downloads/*', '/api/event'],
    },
    env: {
      ASSETS: bindings.assets(),
      ANALYTICS: bindings.analyticsEngineDataset({
        name: 'yakscope_events',
      }),
    },
  },
});
