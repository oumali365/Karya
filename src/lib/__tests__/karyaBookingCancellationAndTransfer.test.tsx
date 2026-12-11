import { describe, expect, it, vi } from 'vitest';
import { closeAfterDraftCancellation } from '../bookingDraftCancellation';

const pendingDraft = {
  booking_id: 'booking-123',
  booking_code: 'KRY-123',
  status: 'pending_payment',
};

describe('closeAfterDraftCancellation', () => {
  it('waits for positive cancellation confirmation before closing', async () => {
    let resolveCancellation!: (value: boolean) => void;
    const cancelDraft = vi.fn(
      () => new Promise<boolean>((resolve) => { resolveCancellation = resolve; }),
    );
    const onClose = vi.fn();

    const closing = closeAfterDraftCancellation({
      booking: pendingDraft,
      submittedSuccess: false,
      cancelDraft,
      onClose,
    });

    expect(cancelDraft).toHaveBeenCalledWith('booking-123', 'KRY-123');
    expect(onClose).not.toHaveBeenCalled();

    resolveCancellation(true);
    await expect(closing).resolves.toEqual({ status: 'closed', cancelledDraft: true });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('keeps the modal open when the cancellation RPC returns false', async () => {
    const onClose = vi.fn();
    const onDraftCancelled = vi.fn();

    await expect(closeAfterDraftCancellation({
      booking: pendingDraft,
      submittedSuccess: false,
      cancelDraft: vi.fn().mockResolvedValue(false),
      onDraftCancelled,
      onClose,
    })).resolves.toEqual({ status: 'not_cancelled' });

    expect(onDraftCancelled).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('keeps the modal open and returns the error when cancellation throws', async () => {
    const onClose = vi.fn();
    const error = new Error('network unavailable');

    const result = await closeAfterDraftCancellation({
      booking: pendingDraft,
      submittedSuccess: false,
      cancelDraft: vi.fn().mockRejectedValue(error),
      onClose,
    });

    expect(result).toEqual({ status: 'failed', error });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes without cancellation after a receipt was submitted', async () => {
    const cancelDraft = vi.fn();
    const onClose = vi.fn();

    await expect(closeAfterDraftCancellation({
      booking: pendingDraft,
      submittedSuccess: true,
      cancelDraft,
      onClose,
    })).resolves.toEqual({ status: 'closed', cancelledDraft: false });

    expect(cancelDraft).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('does not cancel a booking that is no longer pending_payment', async () => {
    const cancelDraft = vi.fn();
    const onClose = vi.fn();

    await expect(closeAfterDraftCancellation({
      booking: { ...pendingDraft, status: 'payment_uploaded' },
      submittedSuccess: false,
      cancelDraft,
      onClose,
    })).resolves.toEqual({ status: 'closed', cancelledDraft: false });

    expect(cancelDraft).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });
});
