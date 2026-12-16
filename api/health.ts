import { withApiErrorGuard } from '../src/server/http.ts';
import { handleHealthCheck } from '../src/server/healthHandler.ts';

export default withApiErrorGuard(handleHealthCheck);
