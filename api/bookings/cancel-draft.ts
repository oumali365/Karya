import { withApiErrorGuard, type ApiRequest, type ApiResponse } from '../../src/server/http.ts';
import { handleCancelDraft } from '../../src/server/bookingHandlers.ts';

export default withApiErrorGuard(async function handler(req: ApiRequest, res: ApiResponse) {
  return handleCancelDraft(req, res);
});
