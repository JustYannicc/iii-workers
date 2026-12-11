// Windows time zone names, as Outlook and Exchange write them in TZID, to the IANA names Google
// takes: the most used of CLDR's windowsZones table (territory 001).
const WINDOWS: Readonly<Record<string, string>> = {
  "AUS Eastern Standard Time": "Australia/Sydney",
  "Central Europe Standard Time": "Europe/Budapest",
  "Central European Standard Time": "Europe/Warsaw",
  "Central Standard Time": "America/Chicago",
  "China Standard Time": "Asia/Shanghai",
  "E. Europe Standard Time": "Europe/Chisinau",
  "Eastern Standard Time": "America/New_York",
  "FLE Standard Time": "Europe/Kiev",
  "GMT Standard Time": "Europe/London",
  "GTB Standard Time": "Europe/Bucharest",
  "India Standard Time": "Asia/Calcutta",
  "Mountain Standard Time": "America/Denver",
  "Pacific Standard Time": "America/Los_Angeles",
  "Romance Standard Time": "Europe/Paris",
  "Russian Standard Time": "Europe/Moscow",
  "Singapore Standard Time": "Asia/Singapore",
  "South Africa Standard Time": "Africa/Johannesburg",
  "Tokyo Standard Time": "Asia/Tokyo",
  UTC: "UTC",
  "W. Europe Standard Time": "Europe/Berlin",
};

const IANA = /^(?:UTC|GMT|[A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+)$/u;

/** The IANA name for a TZID, or undefined for one Google would not know. */
export const ianaZone = (tzid: string): string | undefined => {
  // Some writers put a path or a prefix before the name: /mozilla.org/…/America/Chicago.
  const name = tzid.replace(/^\/.*?\/(?=[A-Z][a-z]+\/)/u, "");
  if (IANA.test(name)) {
    return name;
  }
  return WINDOWS[name];
};
