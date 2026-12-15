import { withApiErrorGuard } from '../../src/server/http.ts';
import { handleAgencySession } from '../../src/server/agencyHandlers.ts';

export default withApiErrorGuard(handleAgencySession);
