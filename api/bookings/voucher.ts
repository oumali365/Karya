import { withApiErrorGuard } from '../../src/server/http.ts';
import { handleBookingVoucher } from '../../src/server/bookingHandlers.ts';

export default withApiErrorGuard(handleBookingVoucher);
