import { withApiErrorGuard } from '../../src/server/http.ts';
import { handleAgencyData } from '../../src/server/agencyHandlers.ts';

export default withApiErrorGuard(handleAgencyData);
