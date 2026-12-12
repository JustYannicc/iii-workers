/** The locale and time zone used to display an instant. */
export interface DisplayFormat {
  readonly locale: string;
  readonly timeZone: string;
}

const { locale, timeZone } = new Intl.DateTimeFormat().resolvedOptions();
export const readerFormat: DisplayFormat = { locale, timeZone };

const standard: Intl.DateTimeFormatOptions = {
  dateStyle: "short",
  timeStyle: "short",
};

export const formatMoment = (
  value: Date | number | string,
  display: DisplayFormat = readerFormat,
  options: Intl.DateTimeFormatOptions = standard
) => {
  const at = new Date(value);
  return Number.isNaN(at.getTime())
    ? String(at)
    : new Intl.DateTimeFormat(display.locale, {
        ...options,
        timeZone: display.timeZone,
      }).format(at);
};
