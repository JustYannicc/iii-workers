const calendarDate = /^\d{4}-\d{2}-\d{2}$/u;
const localTimestamp =
  /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?$/u;

// Date.parse alone accepts days that roll into the next month.
export const validDate = (value: string) => {
  if (!calendarDate.test(value)) {
    return false;
  }
  const time = Date.parse(value);
  return (
    Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
  );
};

export const validTime = (value: string) =>
  localTimestamp.test(value) && validDate(value.slice(0, 10));

export const kiwiDate = (date: string) =>
  date.split("-").toReversed().join("/");
