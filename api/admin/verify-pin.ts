import { withApiErrorGuard } from '../../src/server/http.ts';
import { handleAdminVerifyPin } from '../../src/server/adminHandlers.ts';

export default withApiErrorGuard(handleAdminVerifyPin);
