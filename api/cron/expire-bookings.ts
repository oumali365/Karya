import { withApiErrorGuard } from '../../src/server/http.ts';
import { handleCronExpireBookings } from '../../src/server/cronHandlers.ts';

export default withApiErrorGuard(handleCronExpireBookings);
