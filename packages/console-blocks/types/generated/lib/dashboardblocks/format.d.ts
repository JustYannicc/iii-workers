interface FormatOptions {
    /** @default 1 */
    maximumFractionDigits?: number;
    /** @default 0 */
    minimumFractionDigits?: number;
}
declare function formatNumber(value: number, options?: FormatOptions): string;
/** A whole count, such as a balance of credits, with a real minus below 0: `−1,250`. */
declare function formatCount(value: number): string;
declare function formatCompact(value: number): string;
/**
 * How many decimals a money metric shows. It's chosen for the metric, never for the value, so a column never mixes `$49.00` with `$2,240`.
 * - `whole`: `$48,290`, for totals, MRR and KPIs.
 * - `exact`: the currency's minor units, `$49.00` (`¥4,900`), for an amount someone pays, is owed or is charged: invoices, payments, prices, line items.
 * - `fine`: `exact`, with amounts under one unit to two significant digits (`$0.42`, `$0.0042`), for per-request costs.
 */
type CurrencyPrecision = 'whole' | 'exact' | 'fine';
interface CurrencyOptions {
    /** `$48K` instead of `$48,290`. */
    compact?: boolean;
    /** Rounds a compact amount to this many significant digits, `3` for `$3.58M` and `$437K`, in place of one decimal. */
    significant?: number;
    /** @default 'USD' */
    currency?: string;
    /** @default 'whole' */
    precision?: CurrencyPrecision;
}
declare function getCurrencyDigits(currency?: string): number;
/** A money value in the currency's smallest unit, rounded half away from zero: $1.005 is 101 cents. */
declare function toMinorUnits(value: number, currency?: string): number;
/** The symbol written before an amount: `$` for USD, `€` for EUR, `£` for GBP. */
declare function getCurrencySymbol(currency?: string): string;
declare function formatCurrency(value: number, options?: CurrencyOptions): string;
/** `1st`, `2nd`, `23rd`. */
declare function formatOrdinal(value: number): string;
/** `Ada`, `Ada and Lin`, `Ada, Lin, and Sam`. */
/** Joins with "and", or with "or" for choices: `formatList(['Germany', 'France'], 'or')`. */
declare function formatList(items: string[], joiner?: 'and' | 'or'): string;
/** Takes a ratio: `0.125` is `12.5%`. */
declare function formatPercent(ratio: number, options?: FormatOptions): string;
/** One part's share of a whole: `<0.1%` for a sliver, and a second decimal between 99% and 100%, where `99.5%` can't tell `99.46%` from `99.54%`. */
declare function formatShare(ratio: number): string;
/** A difference with its sign, written with a real minus: `+12`, `−3.5`, `0`. */
declare function formatSigned(value: number, format?: (value: number) => string): string;
/** A ratio written as a multiple, such as a return on ad spend: `3.0x`, `12.4x`, always one decimal so a column of them lines up. */
declare function formatMultiple(value: number): string;
/** Percentage points: `1.2 pts`, `1 pt`. */
declare function formatPoints(value: number, options?: FormatOptions): string;
/** An instant (a `Date`, a timestamp in milliseconds or an ISO string), or a `YYYY-MM-DD` calendar day. */
type DateInput = Date | number | string;
interface ZonedParts {
    day: number;
    hour: number;
    minute: number;
    /** 1 to 12. */
    month: number;
    second: number;
    year: number;
}
/** The wall-clock reading of an instant in `timeZone`, for date math. A `YYYY-MM-DD` string is that day in every zone. */
declare function zonedParts(date: DateInput, timeZone: string): ZonedParts;
/** The `YYYY-MM-DD` day an instant falls on in `timeZone`. */
declare function dayIn(date: DateInput, timeZone: string): string;
/** A `YYYY-MM` or `YYYY-MM-DD` month as a count of months, so months line up by arithmetic. */
declare function monthIndex(month: string): number;
/** The first day of the month `monthIndex` counted, as `YYYY-MM-01`. */
declare function monthStart(index: number): string;
/** The canonical IANA name for `timeZone` (`America/New_York`), or `null` when this runtime doesn't know it. Without one, the runtime's own zone. */
declare function resolveTimeZone(timeZone?: string): string | null;
type HourCycle = 'h12' | 'h23';
/**
 * The clock `locale` reads: `h23` for 15:42, `h12` for 3:42 PM. Without one, the runtime's own
 * locale, which differs between a server and a browser: read it after hydration.
 */
declare function resolveHourCycle(locale?: string): HourCycle;
/** Whether `timeZone` is an IANA name this runtime knows, such as `Europe/London`. */
declare function isTimeZone(timeZone: string): boolean;
/** The zone's offset from GMT at `date`: `GMT-5`, `GMT+5:30`, `GMT`. */
declare function formatTimeZoneOffset(date: DateInput, timeZone: string): string;
/** `Dec 14` in `now`'s year, `Dec 14, 2026` in another or without `now`. An instant is read in `timeZone`; a `YYYY-MM-DD` string is that day. */
declare function formatDay(date: DateInput, now?: DateInput, timeZone?: string): string;
declare const DATE_STYLES: {
    /** `15:42:07`, a 24-hour clock with seconds, for logs, traces and audit trails. */
    clock: {
        hour: "2-digit";
        hourCycle: "h23";
        minute: "2-digit";
        second: "2-digit";
    };
    /** `15:42:07 UTC` */
    'clock-zone': {
        hour: "2-digit";
        hourCycle: "h23";
        minute: "2-digit";
        second: "2-digit";
        timeZoneName: "short";
    };
    /** `Dec 14, 2026` */
    date: {
        day: "numeric";
        month: "short";
        year: "numeric";
    };
    /** `Dec 14, 2026, 15:42:07 UTC`, an event in a log someone may compare with another system's. */
    'date-clock-zone': {
        day: "numeric";
        hour: "2-digit";
        hourCycle: "h23";
        minute: "2-digit";
        month: "short";
        second: "2-digit";
        timeZoneName: "short";
        year: "numeric";
    };
    /** `Dec 14, 2026, 3:42 PM` */
    'date-time': {
        day: "numeric";
        hour: "numeric";
        minute: "2-digit";
        month: "short";
        year: "numeric";
    };
    /** `Dec 14` */
    day: {
        day: "numeric";
        month: "short";
    };
    /** `Dec 14, 15:42`, a log line from another day. */
    'day-clock': {
        day: "numeric";
        hour: "2-digit";
        hourCycle: "h23";
        minute: "2-digit";
        month: "short";
    };
    /** `Dec 14, 3:42 PM` */
    'day-time': {
        day: "numeric";
        hour: "numeric";
        minute: "2-digit";
        month: "short";
    };
    /** `3 PM`, an hour of the day on its own, such as a bar in a chart of the day's hours. */
    hour: {
        hour: "numeric";
    };
    /** `Oct` */
    month: {
        month: "short";
    };
    /** `October` */
    'month-long': {
        month: "long";
    };
    /** `October 2026` */
    'month-long-year': {
        month: "long";
        year: "numeric";
    };
    /** `Oct 2026` */
    'month-year': {
        month: "short";
        year: "numeric";
    };
    /** `3:42 PM` */
    time: {
        hour: "numeric";
        minute: "2-digit";
    };
    /** `15:42`, for someone who reads a 24-hour clock. */
    'time-24': {
        hour: "2-digit";
        hourCycle: "h23";
        minute: "2-digit";
    };
    /** `15:42 UTC`, an incident or a log line read across zones. */
    'time-24-zone': {
        hour: "2-digit";
        hourCycle: "h23";
        minute: "2-digit";
        timeZoneName: "short";
    };
    /** `3:42 PM UTC` */
    'time-zone': {
        hour: "numeric";
        minute: "2-digit";
        timeZoneName: "short";
    };
    /** `Mon` */
    weekday: {
        weekday: "short";
    };
    /** `Mon, Dec 14` */
    'weekday-day': {
        day: "numeric";
        month: "short";
        weekday: "short";
    };
    /** `Mon, 3:42 PM`, a time later this week. */
    'weekday-time': {
        hour: "numeric";
        minute: "2-digit";
        weekday: "short";
    };
    /** `Mon, Dec 14, 2026` */
    'weekday-date': {
        day: "numeric";
        month: "short";
        weekday: "short";
        year: "numeric";
    };
    /** `Mon, Dec 14, 3:42 PM` */
    'weekday-day-time': {
        day: "numeric";
        hour: "numeric";
        minute: "2-digit";
        month: "short";
        weekday: "short";
    };
    /** `Mon, Dec 14, 3:42 PM UTC`, a handover or a deadline people in other zones read. */
    'weekday-day-time-zone': {
        day: "numeric";
        hour: "numeric";
        minute: "2-digit";
        month: "short";
        timeZoneName: "short";
        weekday: "short";
    };
    /** `Dec 14, 15:42 UTC` */
    'day-clock-zone': {
        day: "numeric";
        hour: "2-digit";
        hourCycle: "h23";
        minute: "2-digit";
        month: "short";
        timeZoneName: "short";
    };
    /** `Monday` */
    'weekday-long': {
        weekday: "long";
    };
    /** `Monday, Dec 14` */
    'weekday-long-day': {
        day: "numeric";
        month: "short";
        weekday: "long";
    };
    /** `M` */
    'weekday-narrow': {
        weekday: "narrow";
    };
    /** `2026` */
    year: {
        year: "numeric";
    };
};
type DateStyle = keyof typeof DATE_STYLES;
/** Writes a date in one of the library's styles, read in `timeZone`. A `YYYY-MM-DD` string is that day in any zone. */
declare function formatDate(date: DateInput, style: DateStyle, timeZone?: string): string;
interface DateRangeOptions {
    /** `' to '` in a sentence. @default ' – ' */
    joiner?: string;
    /** @default 'UTC' */
    timeZone?: string;
    /** Ends a range within one year with it too: `Mar 3 – 9, 2026`. */
    year?: boolean;
}
/** `Mar 3 – 9`, `Mar 28 – Apr 3`, `Dec 28, 2025 – Jan 3, 2026`. */
declare function formatDateRange({ end, start }: {
    end: Date;
    start: Date;
}, { joiner, timeZone, year }?: DateRangeOptions): string;
/** Two times of day joined by an en dash, such as `16:00 – 17:00`, each in `style`. */
declare function formatTimeRange({ end, start }: {
    end: DateInput;
    start: DateInput;
}, style: 'time' | 'time-24', timeZone?: string): string;
/** Calendar days from `now` to `date` in `timeZone`: `-1` is yesterday. A `YYYY-MM-DD` string is that day wherever the reader is. */
declare function daysBetween(now: DateInput, date: DateInput, timeZone: string): number;
/** A count of calendar days from today: `today`, `tomorrow`, `in 12 days`, `3 days ago`. */
declare function formatRelativeDays(days: number, style?: Intl.RelativeTimeFormatStyle): string;
/** A heading for a day of a list or an agenda: `Today`, `Yesterday`, `Tomorrow`, then `Monday, Dec 14`. */
declare function formatDayHeading(date: DateInput, now: Date, timeZone?: string): string;
/**
 * When something starts again, to follow "resets": `at 4:00 PM` today, `Wednesday at 1:00 PM` in
 * the next six days, then `Nov 13 at 1:00 PM`, where a weekday would read as today.
 * Pass a fixed `now`, so the server and the browser write the same text.
 */
declare function formatResetTime(date: DateInput, now: Date, timeZone?: string): string;
interface RelativeTimeOptions {
    /** Counts the last minute in seconds, `12 sec. ago`, for something that updates live, such as when data last arrived. `just now` stays for the first 5. */
    seconds?: boolean;
    /** @default 'short' */
    style?: Intl.RelativeTimeFormatStyle;
    /** @default 'UTC' */
    timeZone?: string;
}
/**
 * How long ago or how soon, past or future: `just now`, `5 min. ago`, `in 3 hr.`, `3:42 PM` earlier today, `yesterday`, `in 3 days`, then the day (`Oct 6`).
 * Pass a fixed `now`, so the server and the browser write the same text.
 */
declare function formatRelativeTime(date: DateInput, now: Date, { seconds, style, timeZone }?: RelativeTimeOptions): string;
interface DurationOptions {
    /** `minute` drops the seconds, for time tracked on work: `2 h 59 min`, `0 min`. @default 'millisecond' */
    smallest?: 'millisecond' | 'minute';
    /** `rough` gives one unit up to days, with one decimal under 10, for a typical wait such as a median: `6 min`, `4.5 h`, `1.8 days`. @default 'exact' */
    style?: 'exact' | 'rough';
}
/** A length of time from milliseconds, for thinking, tool calls and runs: `640 ms`, `4.2 s`, `2 min 5 s`, `1 h 20 min`; or roughly, `1.8 days`. */
declare function formatDuration(ms: number, { smallest, style }?: DurationOptions): string;
/** A running timer from milliseconds, hours first: `0:04:09`, `2:59:58`, `12:00:00`. */
declare function formatTimer(ms: number): string;
/** Time left on a countdown, rounded up to the second so it reaches `0:00` only when the time is up: `4:12`, `0:09`, `1:04:09`. */
declare function formatCountdown(ms: number): string;
/** Joins the parts that are set with ` · `. */
declare function joinDetails(...parts: (string | false | null | undefined)[]): string;
export { dayIn, daysBetween, formatCompact, formatCount, formatCountdown, formatCurrency, formatDate, formatDateRange, formatDay, formatDayHeading, formatDuration, formatList, formatMultiple, formatNumber, formatOrdinal, formatPercent, formatPoints, formatRelativeDays, formatRelativeTime, formatResetTime, formatShare, formatSigned, formatTimer, formatTimeRange, formatTimeZoneOffset, getCurrencyDigits, getCurrencySymbol, isTimeZone, joinDetails, monthIndex, monthStart, resolveHourCycle, resolveTimeZone, toMinorUnits, zonedParts, };
export type { CurrencyOptions, DateRangeOptions, CurrencyPrecision, DateInput, DateStyle, DurationOptions, FormatOptions, HourCycle, RelativeTimeOptions, ZonedParts, };
