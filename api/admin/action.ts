import type { ApiRequest, ApiResponse } from '../../src/server/http.ts';
import { handleAdminAction } from '../../src/server/adminHandlers.ts';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  return handleAdminAction(req, res);
}
