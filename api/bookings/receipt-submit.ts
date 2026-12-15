import { withApiErrorGuard } from '../../src/server/http.ts';
import { handleReceiptSubmit } from '../../src/server/bookingHandlers.ts';

export default withApiErrorGuard(handleReceiptSubmit);
