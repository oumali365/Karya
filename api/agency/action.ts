import type { ApiRequest, ApiResponse } from '../../src/server/http.ts';
import { handleAgencyAction } from '../../src/server/agencyHandlers.ts';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  return handleAgencyAction(req, res);
}
