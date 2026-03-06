import Fastify from 'fastify';
import cors from '@fastify/cors';
import { env } from './config/env.js';
import { salesforceRoutes } from './modules/salesforce/salesforce.routes.js';
import { reportsRoutes } from './modules/reports/reports.routes.js';

export function buildApp() {
  const app = Fastify({
    logger: true
  });

  app.register(cors, {
    origin: env.CORS_ORIGIN,
    credentials: true
  });
  app.get('/health', async () => ({ status: 'ok' }));
  app.register(salesforceRoutes, { prefix: '/api/salesforce' });
  app.register(reportsRoutes, { prefix: '/api/reports' });

  return app;
}
