import { isoDateOf } from "../project-parameters";

/** Identifies the exact source cut and place that supplied a term, event or holiday calendar. */
export interface CalendarSource {
  readonly documentId: string;
  readonly revision: string;
  readonly locator: string;
}

/** ISO weekday number: Monday = 1, Sunday = 7. */
export type CalendarWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export interface BusinessCalendar {
  readonly source: CalendarSource;
  /** Inclusive dates for which the declared holiday list is complete. */
  readonly from: string;
  readonly through: string;
  readonly nonworkingWeekdays: readonly CalendarWeekday[];
  readonly holidays: readonly string[];
}

export type CalendarAnchor =
  | { readonly kind: "date"; readonly date: string }
  | { readonly kind: "event"; readonly eventId: string };

export type ElapsedTimeAnchor =
  | { readonly kind: "instant"; readonly instant: string }
  | { readonly kind: "event"; readonly eventId: string };

export type CalendarTermRule =
  | { readonly kind: "fixed"; readonly date: string }
  | { readonly kind: "calendar-days"; readonly from: CalendarAnchor; readonly days: number }
  | { readonly kind: "business-days"; readonly from: CalendarAnchor; readonly days: number; readonly calendar: BusinessCalendar }
  | { readonly kind: "event"; readonly eventId: string }
  | { readonly kind: "estimate"; readonly earliest: string; readonly latest: string }
  | { readonly kind: "elapsed-hours"; readonly from: ElapsedTimeAnchor; readonly hours: number; readonly timeZone: string };

export interface AudienceCalendarTerm {
  readonly id: string;
  /** Exact receiving scope. There is no implicit inheritance or all-audiences entry. */
  readonly audience: string;
  readonly label: string;
  readonly terms: { readonly agreementId: string; readonly wording: string };
  readonly source: CalendarSource;
  readonly rule: CalendarTermRule;
}

/** A reported event occurrence, already scoped for this receiving audience. */
export interface AudienceCalendarEvent {
  readonly id: string;
  readonly audience: string;
  readonly date: string;
  /** Optional separately recorded clock time. A civil date alone never implies midnight. */
  readonly instant?: string;
  readonly source: CalendarSource;
}

export interface AudienceCalendarInput {
  readonly audience: string;
  readonly terms: readonly AudienceCalendarTerm[];
  readonly events?: readonly AudienceCalendarEvent[];
}

export type CalendarTermOutcome =
  | { readonly status: "fixed" | "resolved"; readonly date: string }
  | { readonly status: "pending-event"; readonly eventId: string }
  | { readonly status: "event-time-unknown"; readonly eventId: string }
  | { readonly status: "resolved-instant"; readonly instantUtc: string; readonly date: string;
      readonly localTime: string; readonly timeZone: string; readonly utcOffset: string }
  | { readonly status: "outside-calendar" }
  | { readonly status: "estimated"; readonly earliest: string; readonly latest: string };

export type ReviewedCalendarTerm = Pick<AudienceCalendarTerm, "id" | "label" | "terms" | "source" | "rule"> & {
  readonly outcome: CalendarTermOutcome;
  /** Present only when this audience received the event used to determine the date. */
  readonly eventSource?: CalendarSource;
};

export interface AudienceCalendarReview {
  readonly audience: string;
  readonly dates: readonly ReviewedCalendarTerm[];
}

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const MAX_OFFSET_DAYS = 3660;

function required(value: string, field: string): string {
  if (typeof value !== "string" || !value.trim() || value !== value.trim()) {
    throw new Error(`Enter a non-empty ${field} without extra spaces.`);
  }
  return value;
}

function readableText(value: string, field: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`Enter ${field}.`);
  return value;
}

function sourceOf(source: CalendarSource): CalendarSource {
  return {
    documentId: required(source?.documentId, "source document ID"),
    revision: required(source?.revision, "source revision"),
    locator: readableText(source?.locator, "a source location"),
  };
}

function dayOf(date: string): number {
  if (typeof date !== "string" || isoDateOf(date) !== date) {
    throw new Error("Enter a real date as YYYY-MM-DD.");
  }
  return Date.parse(date) / DAY_MS;
}

function dateOf(day: number): string {
  const date = new Date(day * DAY_MS).toISOString().slice(0, 10);
  if (isoDateOf(date) !== date) throw new Error("The date offset is outside the supported calendar years.");
  return date;
}

function relativeDays(days: number): number {
  if (!Number.isSafeInteger(days) || Math.abs(days) > MAX_OFFSET_DAYS) {
    throw new Error(`Enter a whole day offset between -${MAX_OFFSET_DAYS} and ${MAX_OFFSET_DAYS}.`);
  }
  return days;
}

function calendarOf(input: BusinessCalendar): BusinessCalendar {
  if (!input || typeof input !== "object") throw new Error("Supply an explicit calendar for business days.");
  const from = dayOf(input.from);
  const through = dayOf(input.through);
  if (from > through) throw new Error("The business calendar ends before it starts.");
  if (!Array.isArray(input.nonworkingWeekdays) || !Array.isArray(input.holidays)) {
    throw new Error("Supply the calendar's nonworking weekdays and holidays, even if neither list has entries.");
  }
  const nonworkingWeekdays = [...new Set(input.nonworkingWeekdays)].sort((a, b) => a - b);
  if (nonworkingWeekdays.some((day) => !Number.isInteger(day) || day < 1 || day > 7) || nonworkingWeekdays.length === 7) {
    throw new Error("Use ISO weekday numbers 1 to 7, and leave at least one weekday open.");
  }
  const holidays = [...new Set(input.holidays)].sort();
  for (const date of holidays) {
    const day = dayOf(date);
    if (day < from || day > through) throw new Error("A holiday falls outside this business calendar's declared years or dates.");
  }
  return { source: sourceOf(input.source), from: input.from, through: input.through, nonworkingWeekdays, holidays };
}

function businessDate(start: number, days: number, calendar: BusinessCalendar): number | undefined {
  const from = dayOf(calendar.from);
  const through = dayOf(calendar.through);
  const weekdays = new Set<number>(calendar.nonworkingWeekdays);
  const holidays = new Set(calendar.holidays.map(dayOf));
  if (start < from || start > through) return undefined;
  let at = start;
  let remaining = Math.abs(days);
  while (remaining > 0) {
    at += Math.sign(days);
    if (at < from || at > through) return undefined;
    // The epoch is Thursday (ISO 4). Handle dates preceding it without negative weekdays.
    const weekday = ((at + 3) % 7 + 7) % 7 + 1;
    if (!weekdays.has(weekday) && !holidays.has(at)) remaining--;
  }
  return at;
}

function instantOf(value: string): number {
  const match = typeof value === "string" && /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/u.exec(value);
  if (!match || !match[1] || !Number.isFinite(Date.parse(value)) || value.endsWith("-00:00")) {
    throw new Error("Provide an exact timestamp including seconds and a known UTC offset.");
  }
  dayOf(match[1]);
  return Date.parse(value);
}

function elapsedTimeFormatter(timeZone: string): Intl.DateTimeFormat {
  if (typeof timeZone !== "string" || (timeZone !== "UTC" && !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+$/u.test(timeZone))) {
    throw new Error("Choose an explicit UTC or IANA time zone for this elapsed term.");
  }
  try {
    return new Intl.DateTimeFormat("en-GB", { calendar: "iso8601", numberingSystem: "latn", hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
      second: "2-digit", fractionalSecondDigits: 3, timeZone, timeZoneName: "longOffset" });
  } catch {
    throw new Error("Choose a supported IANA time zone for this elapsed term.");
  }
}

function reviewedInstant(ms: number, timeZone: string, formatter: Intl.DateTimeFormat): CalendarTermOutcome {
  const instantUtc = new Date(ms).toISOString();
  dayOf(instantUtc.slice(0, 10));
  const parts = new Map(formatter.formatToParts(ms).map(({ type, value }) => [type, value]));
  const date = `${parts.get("year")?.padStart(4, "0")}-${parts.get("month")}-${parts.get("day")}`;
  dayOf(date);
  const localTime = `${parts.get("hour")}:${parts.get("minute")}:${parts.get("second")}.${parts.get("fractionalSecond")}`;
  const stated = parts.get("timeZoneName"), utcOffset = stated === "GMT" ? "+00:00" : stated?.replace(/^GMT/u, "");
  if (!utcOffset || !/^[+-]\d{2}:\d{2}$/u.test(utcOffset)) throw new Error("Couldn't determine the local UTC offset for the elapsed term.");
  return { status: "resolved-instant", instantUtc, date, localTime, timeZone, utcOffset };
}

function reviewTerm(term: AudienceCalendarTerm, events: ReadonlyMap<string, AudienceCalendarEvent>): ReviewedCalendarTerm {
  const summary = {
    id: required(term.id, "date ID"),
    label: readableText(term.label, "a date label"),
    terms: { agreementId: required(term.terms?.agreementId, "agreement ID"), wording: readableText(term.terms?.wording, "the terms") },
    source: sourceOf(term.source),
  };
  const rule = term.rule;
  switch (rule?.kind) {
    case "fixed":
      dayOf(rule.date);
      return { ...summary, rule: { kind: rule.kind, date: rule.date }, outcome: { status: "fixed", date: rule.date } };
    case "estimate": {
      if (dayOf(rule.earliest) > dayOf(rule.latest)) throw new Error("An estimated window ends before it starts.");
      const { earliest, latest } = rule;
      return { ...summary, rule: { kind: rule.kind, earliest, latest }, outcome: { status: "estimated", earliest, latest } };
    }
    case "event": {
      const eventId = required(rule.eventId, "event ID");
      const event = events.get(eventId);
      return {
        ...summary, rule: { kind: rule.kind, eventId },
        ...(event ? { eventSource: event.source } : {}),
        outcome: event ? { status: "resolved", date: event.date } : { status: "pending-event", eventId },
      };
    }
    case "elapsed-hours": {
      const { hours, timeZone } = rule;
      if (!Number.isSafeInteger(hours) || Math.abs(hours) > 24 * MAX_OFFSET_DAYS) throw new Error("Choose a supported whole elapsed-hour offset.");
      const formatter = elapsedTimeFormatter(timeZone);
      const anchor = rule.from;
      if (anchor?.kind !== "instant" && anchor?.kind !== "event") throw new Error("Elapsed hours need an exact instant or a named event with a recorded clock time.");
      const from: ElapsedTimeAnchor = anchor.kind === "instant"
        ? { kind: "instant", instant: anchor.instant }
        : { kind: "event", eventId: required(anchor.eventId, "event ID") };
      const reviewedRule = { kind: "elapsed-hours" as const, from, hours, timeZone };
      const event = from.kind === "event" ? events.get(from.eventId) : undefined;
      if (from.kind === "event" && !event) return { ...summary, rule: reviewedRule, outcome: { status: "pending-event", eventId: from.eventId } };
      if (from.kind === "event" && !event?.instant) {
        return { ...summary, rule: reviewedRule, eventSource: event!.source, outcome: { status: "event-time-unknown", eventId: from.eventId } };
      }
      const start = instantOf(from.kind === "instant" ? from.instant : event!.instant!);
      return { ...summary, rule: reviewedRule, ...(event ? { eventSource: event.source } : {}),
        outcome: reviewedInstant(start + hours * HOUR_MS, timeZone, formatter) };
    }
    case "calendar-days":
    case "business-days": {
      const days = relativeDays(rule.days);
      const anchor = rule.from;
      if (anchor?.kind !== "date" && anchor?.kind !== "event") throw new Error("Choose a fixed date or a named event for the offset.");
      const calendar = rule.kind === "business-days" ? calendarOf(rule.calendar) : undefined;
      const from: CalendarAnchor = anchor.kind === "date"
        ? { kind: "date", date: anchor.date }
        : { kind: "event", eventId: required(anchor.eventId, "event ID") };
      const reviewedRule: CalendarTermRule = calendar ? { kind: "business-days", from, days, calendar } : { kind: "calendar-days", from, days };
      const event = from.kind === "event" ? events.get(from.eventId) : undefined;
      if (from.kind === "event" && !event) {
        return { ...summary, rule: reviewedRule, outcome: { status: "pending-event", eventId: from.eventId } };
      }
      const start = dayOf(from.kind === "date" ? from.date : event!.date);
      const day = calendar ? businessDate(start, days, calendar) : start + days;
      return {
        ...summary, rule: reviewedRule,
        ...(event ? { eventSource: event.source } : {}),
        outcome: day === undefined ? { status: "outside-calendar" } : { status: "resolved", date: dateOf(day) },
      };
    }
    default:
      throw new Error("Choose a fixed date, an explicit day or hour offset, an event or an estimated window.");
  }
}

/**
 * Project only the terms and event records explicitly given to the receiving
 * audience; missing and out-of-scope events both read as pending. The anchor
 * is day zero in either direction. A zero offset does not move it to a
 * working day. This is report shaping, not an access-control decision.
 */
export function reviewAudienceDates(input: AudienceCalendarInput): AudienceCalendarReview {
  const audience = required(input.audience, "receiving audience ID");
  const events = new Map<string, AudienceCalendarEvent>();
  for (const event of input.events ?? []) {
    if (event.audience !== audience) continue;
    const id = required(event.id, "event ID");
    if (events.has(id)) throw new Error("This audience has more than one occurrence for an event; choose the source occurrence.");
    dayOf(event.date);
    if (event.instant !== undefined) instantOf(event.instant);
    events.set(id, { id, audience, date: event.date, source: sourceOf(event.source),
      ...(event.instant === undefined ? {} : { instant: event.instant }) });
  }
  const ids = new Set<string>();
  const dates: ReviewedCalendarTerm[] = [];
  for (const term of input.terms) {
    if (term.audience !== audience) continue;
    const result = reviewTerm(term, events);
    if (ids.has(result.id)) throw new Error("This audience has two terms with the same date ID; give each term its own ID.");
    ids.add(result.id);
    dates.push(result);
  }
  return { audience, dates };
}
