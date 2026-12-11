import type { ApiRequest, ApiResponse } from '../../src/server/http.ts';
import { handleAgencyAuth } from '../../src/server/agencyHandlers.ts';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  return handleAgencyAuth(req, res);
}
