import type { ApiRequest, ApiResponse } from '../../src/server/http.ts';
import { handleAdminLogout } from '../../src/server/adminHandlers.ts';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  return handleAdminLogout(req, res);
}
