import { withApiErrorGuard } from '../../src/server/http.ts';
import { handleAgencyAction } from '../../src/server/agencyHandlers.ts';

export default withApiErrorGuard(handleAgencyAction);
