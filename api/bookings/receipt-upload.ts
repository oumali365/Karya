import { withApiErrorGuard } from '../../src/server/http.ts';
import { handleReceiptUploadUrl } from '../../src/server/bookingHandlers.ts';

export default withApiErrorGuard(handleReceiptUploadUrl);
