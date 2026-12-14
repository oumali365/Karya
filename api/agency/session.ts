import type { ApiRequest, ApiResponse } from '../../src/server/http.ts';
import { handleAgencySession } from '../../src/server/agencyHandlers.ts';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  return handleAgencySession(req, res);
}
