import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ApiRequest, ApiResponse } from './src/server/http.ts';
import {
  handleAdminAction,
  handleAdminDashboard,
  handleAdminLogout,
  handleAdminReceiptUrl,
  handleAdminSession,
  handleAdminVerifyPin,
} from './src/server/adminHandlers.ts';
import {
  handleAgencyAction,
  handleAgencyAuth,
  handleAgencyData,
  handleAgencyLogout,
  handleAgencySession,
} from './src/server/agencyHandlers.ts';
import {
  handleBookingVoucher,
  handleReceiptSubmit,
  handleReceiptUploadUrl,
} from './src/server/bookingHandlers.ts';
import { handleCronExpireBookings } from './src/server/cronHandlers.ts';
import { applySeoResponseHeaders } from './src/server/seoHeaders.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export function parsePort(val: string | undefined, defaultPort = 3000): number {
  if (val === undefined || val === null || String(val).trim() === '') {
    return defaultPort;
  }
  const num = Number(val);
  if (Number.isInteger(num) && num > 0 && num <= 65535) {
    return num;
  }
  return defaultPort;
}

const PORT = parsePort(process.env.PORT);
const isProduction = process.env.NODE_ENV === 'production';

function adapt(
  fn: (req: ApiRequest, res: ApiResponse) => unknown | Promise<unknown>,
): express.RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req as unknown as ApiRequest, res as unknown as ApiResponse)).catch(next);
  };
}

async function startServer() {
  const app = express();
  const httpServer = http.createServer(app);
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    applySeoResponseHeaders(req.path, req.query as Record<string, unknown>, (name, value) => {
      res.setHeader(name, value);
    });
    next();
  });

  app.use(express.json({ limit: '8mb' }));
  app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err instanceof SyntaxError && 'status' in err) {
      return res.status(400).json({ ok: false, error: 'صيغة الطلب غير صالحة.' });
    }
    return next(err);
  });

  const sitemapFilePath = path.resolve(
    __dirname,
    isProduction ? 'dist' : 'public',
    'sitemap.xml',
  );
  app.get('/sitemap.xml', (_req, res) => {
    if (!fs.existsSync(sitemapFilePath)) {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      return res
        .status(404)
        .type('text/plain; charset=utf-8')
        .send('Sitemap unavailable: production domain is not configured.');
    }
    return res.type('application/xml; charset=utf-8').sendFile(sitemapFilePath);
  });

  // Health endpoint
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'karya-morocco-spa',
      timestamp: new Date().toISOString(),
    });
  });

  // Admin API routes
  app.get('/api/admin/session', adapt(handleAdminSession));
  app.post('/api/admin/verify-pin', adapt(handleAdminVerifyPin));
  app.post('/api/admin/logout', adapt(handleAdminLogout));
  app.get('/api/admin/dashboard', adapt(handleAdminDashboard));
  app.post('/api/admin/action', adapt(handleAdminAction));
  app.get('/api/admin/receipt-url', adapt(handleAdminReceiptUrl));

  // Agency API routes
  app.get('/api/agency/session', adapt(handleAgencySession));
  app.post('/api/agency/auth', adapt(handleAgencyAuth));
  app.post('/api/agency/logout', adapt(handleAgencyLogout));
  app.get('/api/agency/data', adapt(handleAgencyData));
  app.post('/api/agency/action', adapt(handleAgencyAction));

  // Customer receipt signed upload, final submission, and verified voucher routes
  app.post('/api/bookings/receipt-upload', adapt(handleReceiptUploadUrl));
  app.post('/api/bookings/receipt-submit', adapt(handleReceiptSubmit));
  app.post('/api/bookings/voucher', adapt(handleBookingVoucher));

  // Cron route for stale pending booking expiration
  app.all('/api/cron/expire-bookings', adapt(handleCronExpireBookings));

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const disableHmr = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: !disableHmr,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (req, res) => {
        if (req.path.startsWith('/api/')) {
          return res.status(404).json({ error: 'Not found' });
        }
        return res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Karya server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
