import { getCorrelationId, getHeader, type ApiRequest, type ApiResponse } from './http.ts';
import { safeSecretCompare, sanitizeDatabaseErrorMessage } from './security.ts';
import { getSupabaseServiceClient } from './supabaseAdmin.ts';

export async function handleCronExpireBookings(req: ApiRequest, res: ApiResponse) {
  const startTime = Date.now();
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

  const supabase = getSupabaseServiceClient();
  if (!supabase) {
    console.error(`[Cron Config Failure] Correlation ID: ${correlationId}, Reason: Supabase service client not configured`);
    return res.status(503).json({ error: 'Supabase service client not configured', correlationId });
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
      'Unexpected error during expiration'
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
      autoCompleteErrorMsg = sanitizeDatabaseErrorMessage(error.message, 'Database error during auto-completion');
    } else {
      autoCompleteSuccess = true;
      autoCompletedCount = Number(data ?? 0);
    }
  } catch (err) {
    autoCompleteErrorMsg = sanitizeDatabaseErrorMessage(
      err instanceof Error ? err.message : 'Unexpected error during auto-completion',
      'Unexpected error during auto-completion'
    );
  }
  const autoCompleteDuration = Date.now() - autoCompleteStart;

  const totalDuration = Date.now() - startTime;
  const timestamp = new Date().toISOString();

  // Structured logging
  const logPayload = {
    correlationId,
    timestamp,
    totalDurationMs: totalDuration,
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

  if (expireSuccess && autoCompleteSuccess) {
    console.log(`[Cron Success]`, JSON.stringify(logPayload));
    return res.status(200).json({
      ok: true,
      status: 'success',
      expiredCount: expireCount,
      autoCompletedCount,
      correlationId,
      timestamp,
      operations: logPayload.operations,
    });
  } else if (!expireSuccess && !autoCompleteSuccess) {
    console.error(`[Cron Total Failure]`, JSON.stringify(logPayload));
    return res.status(500).json({
      ok: false,
      status: 'failure',
      expiredCount: expireCount,
      autoCompletedCount,
      correlationId,
      timestamp,
      operations: logPayload.operations,
      error: 'Both cron operations failed',
    });
  } else {
    console.error(`[Cron Partial Failure]`, JSON.stringify(logPayload));
    return res.status(500).json({
      ok: false,
      status: 'partial_failure',
      expiredCount: expireCount,
      autoCompletedCount,
      correlationId,
      timestamp,
      operations: logPayload.operations,
      error: 'One or more cron operations failed',
    });
  }
}
