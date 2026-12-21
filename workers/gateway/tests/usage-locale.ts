// Set the static host's defaults without changing the test process or the page's reader.
class ReaderDateTimeFormat extends globalThis.Intl.DateTimeFormat {
  constructor(
    locales?: Intl.LocalesArgument,
    options?: Intl.DateTimeFormatOptions
  ) {
    super(locales ?? "en-US", { timeZone: "UTC", ...options });
  }
}

export { ReaderDateTimeFormat as "Intl.DateTimeFormat" };
