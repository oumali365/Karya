import type { ApiRequest, ApiResponse } from '../../src/server/http.ts';
import { handleAdminVerifyPin } from '../../src/server/adminHandlers.ts';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  return handleAdminVerifyPin(req, res);
}
