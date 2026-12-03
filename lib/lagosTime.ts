import dayjs, { type Dayjs } from "dayjs";
import timezone from "dayjs/plugin/timezone";
import utc from "dayjs/plugin/utc";

dayjs.extend(utc);
dayjs.extend(timezone);

/**
 * The business runs on Lagos time, but the server's clock is UTC (Vercel), so a
 * plain dayjs() on the server is an hour behind: between 00:00 and 01:00 Lagos
 * time it still says yesterday. Use these on the server for "today", date checks
 * and stamped dates. (The database already uses Africa/Lagos.)
 */
export const BUSINESS_TIME_ZONE = "Africa/Lagos";

/** Now, in Lagos time. */
export function lagosNow(): Dayjs {
	return dayjs().tz(BUSINESS_TIME_ZONE);
}

/** Today's date in Lagos, YYYY-MM-DD. Compare ISO dates against it as strings. */
export function lagosToday(): string {
	return lagosNow().format("YYYY-MM-DD");
}

/** A stored instant (e.g. created_at) as a Lagos date or time. */
export function inLagos(instant: string | Date): Dayjs {
	return dayjs(instant).tz(BUSINESS_TIME_ZONE);
}
