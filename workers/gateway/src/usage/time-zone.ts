import * as Schema from "effect/Schema";

export const isTimeZone = (timeZone: string) => {
  // Intl also accepts raw offsets. Settings name an IANA zone so calendar rules are available.
  if (/^[+-]/u.test(timeZone)) {
    return false;
  }
  try {
    return (
      new Intl.DateTimeFormat("en", { timeZone }).resolvedOptions().timeZone
        .length > 0
    );
  } catch {
    return false;
  }
};

export const TimeZone = Schema.String.check(
  Schema.makeFilter(isTimeZone, { expected: "an IANA time zone" })
);

const detectedZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
export const hostTimeZone =
  detectedZone && isTimeZone(detectedZone) ? detectedZone : "UTC";
