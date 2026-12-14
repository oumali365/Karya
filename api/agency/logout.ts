import type { ApiRequest, ApiResponse } from '../../src/server/http.ts';
import { handleAgencyLogout } from '../../src/server/agencyHandlers.ts';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  return handleAgencyLogout(req, res);
}
