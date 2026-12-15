import { withApiErrorGuard } from '../../src/server/http.ts';
import { handleAgencyLogout } from '../../src/server/agencyHandlers.ts';

export default withApiErrorGuard(handleAgencyLogout);
