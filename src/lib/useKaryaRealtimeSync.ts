import { useEffect, useRef } from 'react';
import { isSupabaseConfigured, supabase } from './supabase';

interface UseKaryaRealtimeSyncOptions {
  enabled?: boolean;
  onSync: () => void | Promise<void>;
  pollIntervalMs?: number;
}

/**
 * Unified synchronization hook for Customer, Agency, and Admin portals:
 * 1) Subscribes to non-PII Supabase Broadcast events on channel `karya:booking-events`.
 * 2) Refreshes on window focus and tab visibility restore.
 * 3) Runs smart periodic polling while active.
 */
export function useKaryaRealtimeSync({
  enabled = true,
  onSync,
  pollIntervalMs = 25_000,
}: UseKaryaRealtimeSyncOptions) {
  const onSyncRef = useRef(onSync);
  onSyncRef.current = onSync;

  useEffect(() => {
    if (!enabled) return;

    const triggerSync = () => {
      void Promise.resolve(onSyncRef.current());
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        triggerSync();
      }
    };

    window.addEventListener('focus', triggerSync);
    document.addEventListener('visibilitychange', handleVisibility);

    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        triggerSync();
      }
    }, pollIntervalMs);

    let channel: ReturnType<typeof supabase.channel> | null = null;
    if (isSupabaseConfigured) {
      channel = supabase
        .channel('karya:booking-events')
        .on('broadcast', { event: 'booking_updated' }, () => {
          triggerSync();
        })
        .subscribe();
    }

    return () => {
      window.removeEventListener('focus', triggerSync);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.clearInterval(intervalId);
      if (channel) {
        void supabase.removeChannel(channel);
      }
    };
  }, [enabled, pollIntervalMs]);
}
