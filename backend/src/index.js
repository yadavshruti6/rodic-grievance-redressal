import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from './db.js';
import { runMigrations } from './migrate.js';
import authRoutes from './routes/auth.js';
import grievanceRoutes from './routes/grievances.js';
import adminRoutes from './routes/admin.js';
import dashboardRoutes from './routes/dashboard.js';
import notificationRoutes from './routes/notifications.js';
import { requireAuth, SESSION_COOKIE } from './auth.js';
import { startEscalationScheduler } from './services/escalation.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function createApp() {
  const app = express();
  // M-10: Render/nginx terminate TLS and set X-Forwarded-For — trust one
  // proxy hop so req.ip (rate limiting) is the real client, not the proxy.
  app.set('trust proxy', 1);
  // H-3: security headers (CSP, X-Frame-Options DENY, nosniff, referrer
  // policy come from helmet's defaults). The API serves JSON only, so the
  // policy is tight: same-origin everything, no inline scripts.
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
      },
    },
    frameguard: { action: 'deny' },
  }));
  // H-4: restrictive CORS — exact origins only. H-1: the session is an
  // HttpOnly cookie, so browsers only send it cross-origin when the
  // server answers with Access-Control-Allow-Credentials — credentials
  // must be true, and the origin must stay an exact allowlist (a '*'
  // origin is forbidden with credentials). Override with CORS_ORIGINS
  // (comma-separated) for preview deployments.
  const CORS_ORIGINS = (process.env.CORS_ORIGINS
    || 'http://localhost:5173,http://localhost:8080,https://rodic-grievance-redressal.vercel.app')
    .split(',').map((s) => s.trim()).filter(Boolean);
  app.use(cors({ origin: CORS_ORIGINS, credentials: true }));
  // H-1 CSRF guard: the session cookie is cross-site (SameSite=None),
  // so a malicious site could make the browser send it with a request.
  // Browsers always attach an Origin header (or a Referer) to a
  // cross-site POST, and our own frontend's origin is on the allowlist.
  // A cookie-authenticated, state-changing request from any other origin
  // is rejected. Bearer-authenticated requests are exempt — the token is
  // not ambient, so there is nothing to forge — and neither are safe
  // methods or requests with no session cookie (login has none yet).
  const CSRF_SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
  app.use((req, res, next) => {
    if (CSRF_SAFE_METHODS.has(req.method)) return next();
    if (!(req.headers.cookie || '').includes(`${SESSION_COOKIE}=`)) return next();
    const origin = req.headers.origin || req.headers.referer || '';
    let allowed = false;
    try {
      allowed = CORS_ORIGINS.includes(new URL(origin).origin);
    } catch { allowed = false; }
    if (!allowed) return res.status(403).json({ error: 'Cross-site request rejected' });
    next();
  });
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

  // L-1: JSON 404 (the Express default is an HTML page that leaks the
  // framework's default error text and is inconsistent with the API).
  app.use((req, res) => res.status(404).json({ error: 'Not found' }));

  // M-1: never leak internal details (e.g. Postgres messages carrying
  // schema internals) in 5xx responses. 4xx messages set deliberately
  // by a route are still returned — they explain what the caller did
  // wrong. Everything is logged server-side.
  app.use((err, req, res, _next) => {
    console.error('[api]', err);
    const status = err.status || 500;
    res.status(status).json({
      error: status >= 500 ? 'Internal server error' : (err.message || 'Internal server error'),
    });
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
