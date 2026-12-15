import { type ApiRequest, type ApiResponse } from '../src/server/http.ts';
import { handleHealthCheck } from '../src/server/healthHandler.ts';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  return handleHealthCheck(req, res);
}
