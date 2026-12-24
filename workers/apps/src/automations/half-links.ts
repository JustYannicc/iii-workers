// A link whose host is not certain when it is saved: a part of it that a run may leave empty, or its
// scheme, comes from somewhere else. What it reaches then is another place than it seems to, so it is
// refused; an address with a part missing is of no use to anybody either.
const PLACEHOLDER = /\{\{[^{}]*\}\}/gu;
const MAY_BE_EMPTY = /\?\s*(?:\|[^{}]*)?\}\}$/u;
/** The scheme and the slashes of a link, as whatever opens it takes them. */
const START =
  /^\s*(?:(?:https?)?:[/\\]*|[a-z][a-z0-9+.-]*:[/\\]{2,}|[/\\]{2,})/iu;

/** Where in `text`, its placeholders taken out, each of them stood. */
const placesOf = (text: string) => {
  const places: { readonly at: number; readonly mayBeEmpty: boolean }[] = [];
  let taken = 0;
  const rest = text.replaceAll(PLACEHOLDER, (placeholder, from: number) => {
    places.push({
      at: from - taken,
      mayBeEmpty: MAY_BE_EMPTY.test(placeholder),
    });
    taken += placeholder.length;
    return "";
  });
  return { places, rest };
};

/** Whether what a link leads to depends on what stands in for a placeholder, unseen by who allows it. */
export const isHalfLink = (text: string): boolean => {
  const { places, rest } = placesOf(text);
  const start = START.exec(rest)?.[0];
  // Something like `10:30` or `: ` is no link, only what is written as one.
  if (
    start === undefined ||
    places.length === 0 ||
    (!/[/\\]$/u.test(start) && !/^\s*https?:$/iu.test(start))
  ) {
    return false;
  }
  const colon = start.indexOf(":");
  const path = rest.slice(start.length).search(/[/?#\\]/u);
  const hostEnds = path === -1 ? rest.length : start.length + path;
  return places.some(
    ({ at, mayBeEmpty }) => at <= colon || (mayBeEmpty && at <= hostEnds)
  );
};
