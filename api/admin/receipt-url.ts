import type { ApiRequest, ApiResponse } from '../../src/server/http.ts';
import { handleAdminReceiptUrl } from '../../src/server/adminHandlers.ts';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  return handleAdminReceiptUrl(req, res);
}
