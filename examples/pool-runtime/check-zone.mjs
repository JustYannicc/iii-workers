// Use the reporting workers' time-zone database, including its IANA links.
// Never substitute an alias for the operator's exact policy spelling.
const zone = process.argv[2];
const today = Temporal.Now.plainDateISO("UTC");
new Intl.DateTimeFormat("en-US", { timeZone: zone }).format(0);

// Cover the longest retained history and the following year. A local
// midnight must denote one instant on Ledger's quarter-hour grid.
let date = today.subtract({ days: 366 });
for (let i = 0; i <= 732; i++) {
  const midnight = Temporal.ZonedDateTime.from(
    { year: date.year, month: date.month, day: date.day, timeZone: zone },
    { disambiguation: "reject" }
  );
  if (
    midnight.timeZoneId !== zone ||
    midnight.epochMilliseconds % 900_000 !== 0
  ) {
    throw new RangeError("Unsupported reporting boundary");
  }
  date = date.add({ days: 1 });
}
