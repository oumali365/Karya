import { withApiErrorGuard } from '../../src/server/http.ts';
import { handleAdminSession } from '../../src/server/adminHandlers.ts';

export default withApiErrorGuard(handleAdminSession);
