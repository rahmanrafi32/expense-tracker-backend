import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';

dayjs.extend(utc);
dayjs.extend(timezone);

export const APP_TIMEZONE = process.env.APP_TIMEZONE || 'Asia/Dhaka';

/** Today's calendar date in the app time zone, as `YYYY-MM-DD`. */
export const appToday = () => dayjs().tz(APP_TIMEZONE).format('YYYY-MM-DD');

/**
 * When a payment dated `day` (`YYYY-MM-DD`) is posted as a transaction. A payment made today
 * gets the current time, so it lists first among today's transactions and counts in any wallet
 * added earlier today; a back-dated one gets local noon, so it stays on its calendar day in
 * every report. (UTC midnight would show as 6:00 AM in Dhaka, sort below the day's other
 * transactions, and fall before a wallet added later that day.)
 */
export function postingTime(day: string, today = appToday()) {
  return day === today
    ? new Date()
    : dayjs.tz(`${day}T12:00:00`, APP_TIMEZONE).toDate();
}

export const localCalendarDay = (value: Date | string) =>
  dayjs(value).tz(APP_TIMEZONE).startOf('day');

export const daysUntilLocalCalendarDay = (value: Date | string) =>
  localCalendarDay(value).diff(dayjs().tz(APP_TIMEZONE).startOf('day'), 'day');

export const formatLocalDate = (
  value: Date | string,
  month: 'short' | 'long' = 'short',
) =>
  new Intl.DateTimeFormat('en-BD', {
    timeZone: APP_TIMEZONE,
    year: 'numeric',
    month,
    day: 'numeric',
  }).format(new Date(value));
