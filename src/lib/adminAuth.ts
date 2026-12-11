import { supabase } from './supabase';

interface AdminVerificationResult {
  isAdmin: boolean;
  email: string | null;
  mode: 'pin' | 'supabase' | null;
}

interface PinVerificationResult {
  ok: boolean;
  error?: string;
  notConfigured?: boolean;
}

// Strict in-memory fallback token only (never written to sessionStorage/localStorage)
let inMemoryAdminToken: string | null = null;

async function getAdminAuthHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'XMLHttpRequest',
  };

  if (inMemoryAdminToken) {
    headers.Authorization = `Bearer ${inMemoryAdminToken}`;
    return headers;
  }

  try {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (session?.access_token) {
      headers.Authorization = `Bearer ${session.access_token}`;
    }
  } catch {
    // Ignore Supabase session retrieval errors
  }

  return headers;
}

export async function adminFetchJson<T = Record<string, unknown>>(
  url: string,
  init: RequestInit = {},
): Promise<T> {
  const authHeaders = await getAdminAuthHeaders();
  const mergedHeaders: Record<string, string> = {
    ...authHeaders,
    ...(init.headers as Record<string, string> | undefined),
  };

  if (init.body && !mergedHeaders['Content-Type']) {
    mergedHeaders['Content-Type'] = 'application/json';
  }

  const res = await fetch(url, {
    ...init,
    credentials: 'include',
    headers: mergedHeaders,
  });

  const payload = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(payload?.error || `فشل الطلب (${res.status})`);
  }
  return payload;
}

/**
 * Verifies the Admin PIN strictly via the server endpoint (`/api/admin/verify-pin`),
 * which sets an HttpOnly HMAC-signed cookie (`karya_admin_session`).
 * No PIN or hash secret is ever stored in localStorage/sessionStorage or browser code.
 */
export async function verifyAdminPin(pinInput: string): Promise<PinVerificationResult> {
  const pin = pinInput.trim();
  if (!pin) {
    return { ok: false, error: 'يرجى إدخال الرمز السري للإدارة.' };
  }

  try {
    const res = await fetch('/api/admin/verify-pin', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
      credentials: 'include',
      body: JSON.stringify({ pin }),
    });

    const payload = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      token?: string;
      error?: string;
      notConfigured?: boolean;
    };

    if (res.ok && payload.ok) {
      if (payload.token) {
        inMemoryAdminToken = payload.token;
      }
      return { ok: true };
    }

    return {
      ok: false,
      notConfigured: Boolean(payload.notConfigured),
      error: payload.error || 'الرمز السري غير صحيح. يرجى التحقق والمحاولة مرة أخرى.',
    };
  } catch {
    return {
      ok: false,
      notConfigured: true,
      error: 'تعذر الاتصال بخادم التحقق من الإدارة. يرجى المحاولة مرة أخرى.',
    };
  }
}

export async function logoutAdminAccess(): Promise<void> {
  const tokenToRevoke = inMemoryAdminToken;
  inMemoryAdminToken = null;

  const headers: Record<string, string> = {
    'X-Requested-With': 'XMLHttpRequest',
  };
  if (tokenToRevoke) {
    headers.Authorization = `Bearer ${tokenToRevoke}`;
  }

  try {
    await fetch('/api/admin/logout', {
      method: 'POST',
      credentials: 'include',
      headers,
    });
  } catch {
    // Ignore network errors on server logout
  }

  try {
    await supabase.auth.signOut();
  } catch {
    try {
      await supabase.auth.signOut({ scope: 'local' });
    } catch {
      // Ignore Supabase local signOut errors
    }
  }
}

export async function verifyAdminAccess(): Promise<AdminVerificationResult> {
  try {
    const headers = await getAdminAuthHeaders();
    const res = await fetch('/api/admin/session', {
      method: 'GET',
      headers,
      credentials: 'include',
    });

    if (res.ok) {
      const data = (await res.json()) as {
        authenticated?: boolean;
        mode?: 'pin' | 'supabase' | null;
        email?: string | null;
      };
      if (data.authenticated) {
        return {
          isAdmin: true,
          email: data.email ?? null,
          mode: data.mode ?? 'pin',
        };
      }
    }
  } catch {
    // Ignore backend errors
  }

  return { isAdmin: false, email: null, mode: null };
}
