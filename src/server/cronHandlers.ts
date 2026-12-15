import crypto from 'node:crypto';
import { getCorrelationId, getHeader, type ApiRequest, type ApiResponse } from './http.ts';
import { safeSecretCompare, sanitizeDatabaseErrorMessage } from './security.ts';
import { getSupabaseServiceClient } from './supabaseAdmin.ts';

export interface CronOperationDetail {
  success: boolean;
  count: number;
  durationMs: number;
  error: string | null;
}

export interface CronMaintenanceResult {
  configured: boolean;
  ok: boolean;
  status: 'success' | 'partial_failure' | 'failure' | 'not_configured';
  expiredCount: number;
  autoCompletedCount: number;
  correlationId: string;
  timestamp: string;
  totalDurationMs: number;
  operations: {
    expire_stale_pending_bookings: CronOperationDetail;
    auto_complete_returned_bookings: CronOperationDetail;
  };
}

export const DEFAULT_INTERNAL_CRON_INTERVAL_MS = 10 * 60 * 1000; // 10 minutes

export async function executeBookingMaintenanceCron(
  correlationId: string = crypto.randomUUID(),
): Promise<CronMaintenanceResult> {
  const startTime = Date.now();
  const timestamp = new Date().toISOString();
  const supabase = getSupabaseServiceClient();

  if (!supabase) {
    return {
      configured: false,
      ok: false,
      status: 'not_configured',
      expiredCount: 0,
      autoCompletedCount: 0,
      correlationId,
      timestamp,
      totalDurationMs: Date.now() - startTime,
      operations: {
        expire_stale_pending_bookings: {
          success: false,
          count: 0,
          durationMs: 0,
          error: 'Supabase service client not configured',
        },
        auto_complete_returned_bookings: {
          success: false,
          count: 0,
          durationMs: 0,
          error: 'Supabase service client not configured',
        },
      },
    };
  }

  // Operation A: Unpaid Booking Expiration
  let expireSuccess = false;
  let expireCount = 0;
  let expireErrorMsg: string | null = null;
  const expireStart = Date.now();

  try {
    const { data, error } = await supabase.rpc('expire_stale_pending_bookings', { p_limit: 100 });
    if (error) {
      expireErrorMsg = sanitizeDatabaseErrorMessage(error.message, 'Database error during expiration');
    } else {
      expireSuccess = true;
      expireCount = Number(data ?? 0);
    }
  } catch (err) {
    expireErrorMsg = sanitizeDatabaseErrorMessage(
      err instanceof Error ? err.message : 'Unexpected error during expiration',
      'Unexpected error during expiration',
    );
  }
  const expireDuration = Date.now() - expireStart;

  // Operation B: Automatic Booking Completion
  let autoCompleteSuccess = false;
  let autoCompletedCount = 0;
  let autoCompleteErrorMsg: string | null = null;
  const autoCompleteStart = Date.now();

  try {
    const { data, error } = await supabase.rpc('auto_complete_returned_bookings', { p_limit: 100 });
    if (error) {
      autoCompleteErrorMsg = sanitizeDatabaseErrorMessage(
        error.message,
        'Database error during auto-completion',
      );
    } else {
      autoCompleteSuccess = true;
      autoCompletedCount = Number(data ?? 0);
    }
  } catch (err) {
    autoCompleteErrorMsg = sanitizeDatabaseErrorMessage(
      err instanceof Error ? err.message : 'Unexpected error during auto-completion',
      'Unexpected error during auto-completion',
    );
  }
  const autoCompleteDuration = Date.now() - autoCompleteStart;

  const totalDurationMs = Date.now() - startTime;
  const status: CronMaintenanceResult['status'] =
    expireSuccess && autoCompleteSuccess
      ? 'success'
      : !expireSuccess && !autoCompleteSuccess
        ? 'failure'
        : 'partial_failure';

  return {
    configured: true,
    ok: status === 'success',
    status,
    expiredCount: expireCount,
    autoCompletedCount,
    correlationId,
    timestamp,
    totalDurationMs,
    operations: {
      expire_stale_pending_bookings: {
        success: expireSuccess,
        count: expireCount,
        durationMs: expireDuration,
        error: expireErrorMsg,
      },
      auto_complete_returned_bookings: {
        success: autoCompleteSuccess,
        count: autoCompletedCount,
        durationMs: autoCompleteDuration,
        error: autoCompleteErrorMsg,
      },
    },
  };
}

export async function handleCronExpireBookings(req: ApiRequest, res: ApiResponse) {
  const correlationId = getCorrelationId(req, res);

  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed', correlationId });
  }

  const expectedSecret = (process.env.CRON_SECRET || '').trim();
  const authHeader = getHeader(req, 'authorization') || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

  if (!expectedSecret || !bearer || !safeSecretCompare(bearer, expectedSecret)) {
    console.error(`[Cron Auth Failure] Correlation ID: ${correlationId}, Reason: Unauthorized cron execution`);
    return res.status(401).json({ error: 'Unauthorized cron execution', correlationId });
  }

  const result = await executeBookingMaintenanceCron(correlationId);
  if (!result.configured) {
    console.error(`[Cron Config Failure] Correlation ID: ${correlationId}, Reason: Supabase service client not configured`);
    return res.status(503).json({ error: 'Supabase service client not configured', correlationId });
  }

  const logPayload = {
    correlationId: result.correlationId,
    timestamp: result.timestamp,
    totalDurationMs: result.totalDurationMs,
    operations: result.operations,
  };

  if (result.status === 'success') {
    console.log(`[Cron Success]`, JSON.stringify(logPayload));
    return res.status(200).json({
      ok: true,
      status: 'success',
      expiredCount: result.expiredCount,
      autoCompletedCount: result.autoCompletedCount,
      correlationId: result.correlationId,
      timestamp: result.timestamp,
      operations: result.operations,
    });
  } else if (result.status === 'failure') {
    console.error(`[Cron Total Failure]`, JSON.stringify(logPayload));
    return res.status(500).json({
      ok: false,
      status: 'failure',
      expiredCount: result.expiredCount,
      autoCompletedCount: result.autoCompletedCount,
      correlationId: result.correlationId,
      timestamp: result.timestamp,
      operations: result.operations,
      error: 'Both cron operations failed',
    });
  } else {
    console.error(`[Cron Partial Failure]`, JSON.stringify(logPayload));
    return res.status(500).json({
      ok: false,
      status: 'partial_failure',
      expiredCount: result.expiredCount,
      autoCompletedCount: result.autoCompletedCount,
      correlationId: result.correlationId,
      timestamp: result.timestamp,
      operations: result.operations,
      error: 'One or more cron operations failed',
    });
  }
}

export function shouldEnableInternalMaintenanceScheduler(): boolean {
  if (process.env.VERCEL === '1') return false;
  if (process.env.DISABLE_INTERNAL_CRON === 'true') return false;
  if (process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST)) return false;
  return Boolean(getSupabaseServiceClient());
}

/**
 * Lightweight non-Vercel fallback scheduler for long-lived Node servers (e.g., server.ts).
 * Uses an overlap guard and `.unref()` so periodic maintenance never blocks graceful shutdown.
 */
export function startInternalMaintenanceScheduler(options?: {
  intervalMs?: number;
  forceEnable?: boolean;
  onTickResult?: (result: CronMaintenanceResult) => void;
}): { enabled: boolean; stop: () => void } {
  const enabled = options?.forceEnable ? true : shouldEnableInternalMaintenanceScheduler();
  if (!enabled) {
    return { enabled: false, stop: () => {} };
  }

  const intervalMs = Math.max(60_000, options?.intervalMs ?? DEFAULT_INTERNAL_CRON_INTERVAL_MS);
  let inFlight = false;

  const runTick = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const result = await executeBookingMaintenanceCron();
      options?.onTickResult?.(result);
      if (result.configured && result.status !== 'success') {
        console.warn('[InternalCron Warning]', JSON.stringify({
          correlationId: result.correlationId,
          status: result.status,
          operations: result.operations,
        }));
      }
    } catch (err) {
      console.error('[InternalCron Error]', err instanceof Error ? err.message : 'unknown');
    } finally {
      inFlight = false;
    }
  };

  const timer = setInterval(() => {
    void runTick();
  }, intervalMs);

  timer.unref?.();

  return {
    enabled: true,
    stop: () => {
      clearInterval(timer);
    },
  };
}
