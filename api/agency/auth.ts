import { withApiErrorGuard } from '../../src/server/http.ts';
import { handleAgencyAuth } from '../../src/server/agencyHandlers.ts';

export default withApiErrorGuard(handleAgencyAuth);
