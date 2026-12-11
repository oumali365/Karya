import type { ApiRequest, ApiResponse } from '../../src/server/http.ts';
import { handleAdminSession } from '../../src/server/adminHandlers.ts';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  return handleAdminSession(req, res);
}
