import type { ApiRequest, ApiResponse } from '../../src/server/http.ts';
import { handleReceiptUploadUrl } from '../../src/server/bookingHandlers.ts';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  return handleReceiptUploadUrl(req, res);
}
