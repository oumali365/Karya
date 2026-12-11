import type { ApiRequest, ApiResponse } from '../src/server/http.ts';

export default function handler(req: ApiRequest, res: ApiResponse) {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  return res.json({
    status: 'ok',
    service: 'karya-morocco-spa',
    timestamp: new Date().toISOString(),
  });
}
