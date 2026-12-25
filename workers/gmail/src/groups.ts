// Who a header of people names, one entry each, read without what mail programs write around them: a
// list with a name (`Friends: ada@example.com, bo@example.com;`, as Apple Mail writes a group), the
// same with nobody in it (`undisclosed-recipients:;`), and a semicolon after the last one.
import { splitAddresses } from "./mime.ts";
import { hasAt } from "./people.ts";
import { answeredText } from "./raw-head.ts";

/** An entry a list with a name begins in: the name, plain or in quotes, and what follows its colon. */
const BEGINS = /^(?<name>"(?:[^"\\]|\\.)*"\s*|[^:;<>()[\]\\"]*):(?<rest>.*)$/su;
/** A list of nobody that a program put between angle brackets. */
const BRACKETED_NOBODY = /^<[^:;<>()[\]\\"]*:\s*;>$/u;
const ENDS = /\s*;$/u;

/** What follows the name of a list; undefined for an entry that begins none, or names somebody. */
const begun = (entry: string) => {
  const { name = "", rest } = BEGINS.exec(entry)?.groups ?? {};
  return hasAt(answeredText(name)) ? undefined : rest;
};

/**
 * The entries of one header. A list is only opened when it is closed again, and what is in it is
 * held to what any other entry is: whatever this cannot read stays as it is written, for whoever
 * asks to refuse it.
 */
export const entriesIn = (value: string): string[] => {
  const found: string[] = [];
  let list: { readonly people: string[]; readonly written: string[] } | null =
    null;
  const written = splitAddresses(value).filter(
    (entry) => !BRACKETED_NOBODY.test(entry)
  );
  for (const [index, entry] of written.entries()) {
    const rest: string | undefined = list === null ? begun(entry) : entry;
    if (rest === undefined) {
      found.push(
        index === written.length - 1 ? entry.replace(ENDS, "") : entry
      );
      continue;
    }
    list ??= { people: [], written: [] };
    list.written.push(entry);
    list.people.push(rest.replace(ENDS, "").trim());
    if (ENDS.test(rest)) {
      found.push(...list.people.filter((each) => each !== ""));
      list = null;
    }
  }
  return [...found, ...(list?.written ?? [])];
};
