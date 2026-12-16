import crypto from 'node:crypto';
import net from 'node:net';

export interface ApiRequest {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
  query?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string | undefined };
}

export interface ApiResponse {
  status(code: number): ApiResponse;
  json(body: unknown): unknown;
  setHeader(name: string, value: string | string[]): unknown;
}

export function getHeader(req: ApiRequest, name: string): string | undefined {
  const lower = name.toLowerCase();
  const val = req.headers[lower] ?? req.headers[name];
  if (Array.isArray(val)) return val[0];
  return typeof val === 'string' ? val : undefined;
}

export function getQueryParam(req: ApiRequest, name: string): string | undefined {
  const val = req.query?.[name];
  if (Array.isArray(val)) return val[0];
  return typeof val === 'string' ? val : undefined;
}

export function getCorrelationId(req: ApiRequest, res: ApiResponse): string {
  const existing = getHeader(req, 'x-correlation-id')?.trim();
  const correlationId =
    existing && /^[a-zA-Z0-9_-]{8,64}$/.test(existing)
      ? existing
      : crypto.randomUUID();
  res.setHeader('X-Correlation-Id', correlationId);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  return correlationId;
}

export function setNoStoreHeaders(res: ApiResponse): void {
  res.setHeader('Cache-Control', 'no-store, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
}

export function normalizeIp(raw: string | undefined | null): string {
  if (!raw || typeof raw !== 'string') return 'unknown';
  let value = raw.trim().toLowerCase();
  if (!value) return 'unknown';

  // Strip zone ID if present (e.g., fe80::1%eth0)
  const zoneIdx = value.indexOf('%');
  if (zoneIdx !== -1) {
    value = value.slice(0, zoneIdx);
  }

  // Strip IPv6 brackets and optional port (e.g., [::1]:8080)
  if (value.startsWith('[')) {
    const closeIdx = value.indexOf(']');
    if (closeIdx > 1) {
      value = value.slice(1, closeIdx);
    }
  } else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(value)) {
    // Strip IPv4 port (e.g., 10.0.0.1:54321)
    value = value.slice(0, value.lastIndexOf(':'));
  }

  // Direct IPv4-mapped IPv6 dotted form (::ffff:10.0.0.1)
  if (value.startsWith('::ffff:')) {
    const v4Candidate = value.slice(7);
    if (net.isIPv4(v4Candidate)) {
      return v4Candidate;
    }
  }

  if (net.isIPv4(value)) {
    return value;
  }

  if (net.isIPv6(value)) {
    try {
      const hostname = new URL(`http://[${value}]/`).hostname;
      const canonical =
        hostname.startsWith('[') && hostname.endsWith(']')
          ? hostname.slice(1, -1).toLowerCase()
          : hostname.toLowerCase();

      // Convert hex IPv4-mapped IPv6 (e.g. ::ffff:a00:1) to dotted IPv4
      const mappedMatch = canonical.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
      if (mappedMatch) {
        const hi = parseInt(mappedMatch[1], 16);
        const lo = parseInt(mappedMatch[2], 16);
        return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      }
      return canonical;
    } catch {
      return value;
    }
  }

  return 'unknown';
}

function getRawHeader(req: ApiRequest, name: string): string | string[] | undefined {
  if (!req || !req.headers || typeof req.headers !== 'object') return undefined;
  const lower = name.toLowerCase();
  if (lower in req.headers) return req.headers[lower];
  if (name in req.headers) return req.headers[name];
  for (const [key, value] of Object.entries(req.headers)) {
    if (key.toLowerCase() === lower) {
      return value;
    }
  }
  return undefined;
}

export function getClientIp(req: ApiRequest): string {
  if (process.env.VERCEL === '1') {
    const rawHeader = getRawHeader(req, 'x-vercel-forwarded-for');
    let candidate: string | undefined;

    if (typeof rawHeader === 'string') {
      candidate = rawHeader;
    } else if (Array.isArray(rawHeader)) {
      if (rawHeader.length !== 1 || typeof rawHeader[0] !== 'string') {
        return 'unknown';
      }
      candidate = rawHeader[0];
    } else {
      return 'unknown';
    }

    if (candidate.includes(',')) {
      return 'unknown';
    }

    return normalizeIp(candidate);
  }

  return normalizeIp(req?.socket?.remoteAddress);
}

export function parseJsonBody<T = Record<string, unknown>>(req: ApiRequest): T {
  if (!req.body) return {} as T;
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body) as T;
    } catch {
      return {} as T;
    }
  }
  if (typeof req.body === 'object') {
    return req.body as T;
  }
  return {} as T;
}

export function isSecurityConfigError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.message.includes('[SECURITY ERROR]') ||
      err.message.includes('ADMIN_SESSION_SECRET') ||
      err.message.includes('RATE_LIMIT_SECRET') ||
      err.message.includes('VOUCHER_SIGNING_SECRET'))
  );
}

export function withApiErrorGuard(
  handler: (req: ApiRequest, res: ApiResponse) => unknown | Promise<unknown>,
): (req: ApiRequest, res: ApiResponse) => Promise<unknown> {
  return async (req: ApiRequest, res: ApiResponse) => {
    const correlationId = getCorrelationId(req, res);
    try {
      return await handler(req, res);
    } catch (err) {
      const configIssue = isSecurityConfigError(err);
      console.error(
        `[API Error] correlationId=${correlationId} configIssue=${configIssue}`,
        err instanceof Error ? err.name : 'UnknownError',
      );
      return res.status(configIssue ? 503 : 500).json({
        ok: false,
        ...(configIssue ? { notConfigured: true } : {}),
        error: configIssue
          ? 'إعدادات أمان الخادم غير مكتملة في بيئة التشغيل الحالية.'
          : 'حدث خطأ غير متوقع في الخادم. يرجى المحاولة لاحقاً.',
        correlationId,
      });
    }
  };
}

