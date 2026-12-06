import { pathToFileURL } from 'url';
import type Database from 'better-sqlite3';
import express, { type Express } from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { createApiRouter, createSimulationController } from '../api/routes.ts';
import { config } from './config/env.ts';
import { createDatabase } from '../database/connection.ts';
import { seedDatabase } from '../database/seed-data.ts';
import { apiRateLimiter, buildSecurityMiddleware, errorHandler } from './middleware/security.ts';

export function createApp(options?: { db?: Database.Database; autoSeed?: boolean }): {
  app: Express;
  db: Database.Database;
} {
  const db = options?.db ?? createDatabase(config.databasePath);

  if (options?.autoSeed !== false) {
    const clientCount = (db.prepare('SELECT COUNT(*) AS cnt FROM clients').get() as { cnt: number }).cnt;
    if (clientCount === 0) {
      seedDatabase(db, {
        seed: config.simulationSeed,
        startDate: config.simulationStartDate,
        totalDays: config.simulationDays,
      });
    }
  }

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '256kb' }));
  app.use(...buildSecurityMiddleware(config.corsOrigin));
  app.use('/api', apiRateLimiter);

  const simController = createSimulationController(db);
  app.use('/api/v1', createApiRouter(db, simController));
  app.use(errorHandler);

  return { app, db };
}

export async function startServer(): Promise<void> {
  const { app, db } = createApp({ autoSeed: true });
  const httpServer = http.createServer(app);
  let viteClose: (() => Promise<void>) | null = null;

  if (config.nodeEnv !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
    viteClose = () => vite.close();
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  let retries = 0;
  httpServer.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE' && retries < 5) {
      retries += 1;
      setTimeout(() => {
        httpServer.listen(config.port, '0.0.0.0');
      }, 400);
      return;
    }
    console.error('HTTP server error:', err);
    process.exit(1);
  });

  const shutdown = () => {
    httpServer.close(async () => {
      try {
        if (viteClose) await viteClose();
        db.close();
      } catch {
        // ignore close errors during exit
      }
      process.exit(0);
    });
  };

  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);

  httpServer.listen(config.port, '0.0.0.0', () => {
    console.log(`Yubi Sentinel server listening on http://0.0.0.0:${config.port}`);
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startServer().catch((err) => {
    console.error('Failed to start Yubi Sentinel server:', err);
    process.exit(1);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  startServer().catch((err) => {
    console.error('Failed to start Yubi Sentinel server:', err);
    process.exit(1);
  });
}