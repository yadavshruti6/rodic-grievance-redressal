import express from 'express';
import cors from 'cors';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from './db.js';
import { runMigrations } from './migrate.js';
import authRoutes from './routes/auth.js';
import grievanceRoutes from './routes/grievances.js';
import adminRoutes from './routes/admin.js';
import dashboardRoutes from './routes/dashboard.js';
import notificationRoutes from './routes/notifications.js';
import { requireAuth } from './auth.js';
import { startEscalationScheduler } from './services/escalation.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function createApp() {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true }));

  app.get('/api/health', (req, res) => res.json({ ok: true, service: 'rodic-grievance-api' }));
  app.use('/api/auth', authRoutes);
  app.use('/api/grievances', grievanceRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api/dashboard', dashboardRoutes);
  app.use('/api/notifications', notificationRoutes);

  // Package list for the raise-grievance form and the list filter.
  // Any signed-in user may read it; it contains no sensitive data.
  app.get('/api/packages', requireAuth, async (req, res, next) => {
    try {
      const { rows } = await pool.query('SELECT * FROM packages ORDER BY code');
      res.json(rows);
    } catch (err) { next(err); }
  });

  app.use((err, req, res, _next) => {
    console.error('[api]', err);
    res.status(err.status || 500).json({ error: err.message || 'Internal server error' });
  });
  return app;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const PORT = Number(process.env.PORT || 4000);
  // Fix pass 8: apply pending schema changes BEFORE listening, so the
  // server never serves code against a stale database. The Render web
  // service starts with `node src/index.js` and never ran `npm run
  // migrate` — that is how fix pass 7's audit_log.scope column never
  // reached the live database and broke the whole Admin section. The
  // migration is idempotent (see migrate.js), so a failed boot retries
  // cleanly on the next start; a failed migration exits here instead
  // of serving 500s on every Admin request.
  try {
    await runMigrations();
  } catch (err) {
    console.error('[api] startup migration failed — refusing to serve with a stale schema:', err.message);
    await pool.end();
    process.exit(1);
  }
  const app = createApp();
  // NOTE: uploads are intentionally NOT served statically — every download
  // goes through /api/grievances/attachments/:id/download, which enforces
  // the server-side visibility rules (contractors can never fetch internal
  // files, even with a direct URL). Serving /uploads publicly would leak
  // internal attachments.
  app.listen(PORT, () => {
    console.log(`[api] Rodic grievance API listening on :${PORT}`);
    console.log('[api] Escalation sweep: every 60s + on boot');
    startEscalationScheduler(60_000);
  });
  process.on('SIGINT', async () => { await pool.end(); process.exit(0); });
  process.on('SIGTERM', async () => { await pool.end(); process.exit(0); });
}
