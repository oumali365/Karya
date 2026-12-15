import { withApiErrorGuard } from '../../src/server/http.ts';
import { handleAdminReceiptUrl } from '../../src/server/adminHandlers.ts';

export default withApiErrorGuard(handleAdminReceiptUrl);
