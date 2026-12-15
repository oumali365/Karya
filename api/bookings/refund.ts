import { withApiErrorGuard, type ApiRequest, type ApiResponse } from '../../src/server/http.ts';
import { handleCustomerRefundRequest } from '../../src/server/bookingHandlers.ts';

export default withApiErrorGuard(async function handler(req: ApiRequest, res: ApiResponse) {
  return handleCustomerRefundRequest(req, res);
});
