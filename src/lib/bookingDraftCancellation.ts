export type DraftForClose = {
  booking_id: string;
  booking_code: string;
  status: string;
};

export type DraftCloseResult =
  | { status: 'closed'; cancelledDraft: boolean }
  | { status: 'not_cancelled' }
  | { status: 'failed'; error: unknown };

type CloseAfterDraftCancellationOptions = {
  booking: DraftForClose | null;
  submittedSuccess: boolean;
  cancelDraft: (bookingId: string, bookingCode: string) => Promise<boolean>;
  onDraftCancelled?: () => void;
  onClose: () => void;
};

/**
 * Keeps the modal open until a pending draft cancellation is positively confirmed.
 * Callers that own the modal lifecycle must await this function before unmounting it.
 */
export async function closeAfterDraftCancellation({
  booking,
  submittedSuccess,
  cancelDraft,
  onDraftCancelled,
  onClose,
}: CloseAfterDraftCancellationOptions): Promise<DraftCloseResult> {
  if (!booking || submittedSuccess || booking.status !== 'pending_payment') {
    onClose();
    return { status: 'closed', cancelledDraft: false };
  }

  try {
    const cancelled = await cancelDraft(booking.booking_id, booking.booking_code);
    if (cancelled !== true) {
      return { status: 'not_cancelled' };
    }

    onDraftCancelled?.();
    onClose();
    return { status: 'closed', cancelledDraft: true };
  } catch (error) {
    return { status: 'failed', error };
  }
}
