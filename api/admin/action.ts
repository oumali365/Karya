import { withApiErrorGuard } from '../../src/server/http.ts';
import { handleAdminAction } from '../../src/server/adminHandlers.ts';

export default withApiErrorGuard(handleAdminAction);
