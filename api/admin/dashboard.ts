import { withApiErrorGuard } from '../../src/server/http.ts';
import { handleAdminDashboard } from '../../src/server/adminHandlers.ts';

export default withApiErrorGuard(handleAdminDashboard);
