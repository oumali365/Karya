import { withApiErrorGuard } from '../../src/server/http.ts';
import { handleAdminLogout } from '../../src/server/adminHandlers.ts';

export default withApiErrorGuard(handleAdminLogout);
