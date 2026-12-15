import { withApiErrorGuard, type ApiRequest, type ApiResponse } from '../../src/server/http.ts';
import { handleCustomerSubmitReview } from '../../src/server/bookingHandlers.ts';

export default withApiErrorGuard(async function handler(req: ApiRequest, res: ApiResponse) {
  return handleCustomerSubmitReview(req, res);
});
