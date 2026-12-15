import { useEffect, useRef } from 'react';
import { isSupabaseConfigured, supabase } from './supabase';

export const KARYA_BOOKING_REALTIME_CHANNEL = 'karya:booking-events';
export const KARYA_BOOKING_REALTIME_EVENT = 'booking_updated';

interface UseKaryaRealtimeSyncOptions {
  enabled?: boolean;
  onSync: () => void | Promise<void>;
  pollIntervalMs?: number;
}

type SyncListener = () => void;

// Shared ref-counted broadcast subscription so multiple mounted views or React StrictMode
// remounts do not prematurely tear down `karya:booking-events` for sibling subscribers.
const activeListeners = new Set<SyncListener>();
let sharedChannel: ReturnType<typeof supabase.channel> | null = null;

function ensureSharedChannelSubscribed(): void {
  if (!isSupabaseConfigured || sharedChannel || activeListeners.size === 0) return;

  sharedChannel = supabase
    .channel(KARYA_BOOKING_REALTIME_CHANNEL, {
      config: {
        broadcast: {
          self: false,
          ack: false,
        },
      },
    })
    .on('broadcast', { event: KARYA_BOOKING_REALTIME_EVENT }, () => {
      for (const listener of activeListeners) {
        try {
          listener();
        } catch {
          // Listener handles its own async errors; keep sibling listeners running
        }
      }
    })
    .subscribe((status) => {
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        // Fallback visibility/focus + polling remains active without throwing
        if (sharedChannel) {
          const stale = sharedChannel;
          sharedChannel = null;
          void supabase.removeChannel(stale);
        }
      }
    });
}

export function subscribeToBookingRealtimeEvents(listener: SyncListener): () => void {
  activeListeners.add(listener);
  ensureSharedChannelSubscribed();

  return () => {
    activeListeners.delete(listener);
    if (activeListeners.size === 0 && sharedChannel) {
      const channelToRemove = sharedChannel;
      sharedChannel = null;
      void supabase.removeChannel(channelToRemove);
    }
  };
}

/**
 * Unified synchronization hook for Customer, Agency, and Admin portals:
 * 1) Subscribes to non-PII Supabase Broadcast events on channel `karya:booking-events` via ref-counted hub.
 * 2) Refreshes on window focus and tab visibility restore.
 * 3) Runs smart periodic polling while active, coalescing in-flight sync calls.
 */
export function useKaryaRealtimeSync({
  enabled = true,
  onSync,
  pollIntervalMs = 25_000,
}: UseKaryaRealtimeSyncOptions) {
  const onSyncRef = useRef(onSync);
  onSyncRef.current = onSync;
  const syncInFlightRef = useRef(false);

  useEffect(() => {
    if (!enabled) return;

    const triggerSync = () => {
      if (syncInFlightRef.current) return;
      syncInFlightRef.current = true;
      void Promise.resolve()
        .then(() => onSyncRef.current())
        .catch(() => {
          // Portal callers manage their own user-facing error state
        })
        .finally(() => {
          syncInFlightRef.current = false;
        });
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        triggerSync();
      }
    };

    window.addEventListener('focus', triggerSync);
    document.addEventListener('visibilitychange', handleVisibility);

    const safePollMs = Math.max(5_000, pollIntervalMs);
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        triggerSync();
      }
    }, safePollMs);

    const unsubscribeRealtime = subscribeToBookingRealtimeEvents(triggerSync);

    return () => {
      window.removeEventListener('focus', triggerSync);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.clearInterval(intervalId);
      unsubscribeRealtime();
    };
  }, [enabled, pollIntervalMs]);
}
