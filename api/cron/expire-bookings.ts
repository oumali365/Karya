import type { ApiRequest, ApiResponse } from '../../src/server/http.ts';
import { handleCronExpireBookings } from '../../src/server/cronHandlers.ts';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  return handleCronExpireBookings(req, res);
}
