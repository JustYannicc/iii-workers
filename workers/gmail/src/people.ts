// Whom a mail goes to, as far as its To, Cc and Bcc surely say. Programs write these headers in ways
// that leave several people in one entry (a comment with a quote in it, semicolons between them), and a
// line that took the last address of it would hide the others.

/** One address: two parts at one `@`, with nothing in them that could end it or begin another. */
const ADDRESS =
  /^[^\s\p{C}\p{Z}\p{Default_Ignorable_Code_Point}<>()[\]\\,;:"@\uFE6B\uFF20]+@[^\s\p{C}\p{Z}\p{Default_Ignorable_Code_Point}<>()[\]\\,;:"@\uFE6B\uFF20]+$/u;
/** A name and what stands in the last angle brackets. */
const NAMED = /^(?<name>.*)<(?<address>[^<>]*)>$/su;
/** An at sign, as any program may read one. */
const AT = /[@\uFE6B\uFF20]/u;

export interface Person {
  readonly address: string;
}

/**
 * The one person an entry names, by an address alone or as `name <address>`; undefined for one that
 * could be read as anybody else besides, such as a name with another address in it.
 */
export const onePerson = (entry: string): Person | undefined => {
  const { address = entry, name = "" } = NAMED.exec(entry)?.groups ?? {};
  const isNamedSo = name.trim().toLowerCase() === address.toLowerCase();
  return !ADDRESS.test(address) || (AT.test(name) && !isNamedSo)
    ? undefined
    : { address };
};

/** The address alone of somebody named with it; all of an entry that is not surely one person. */
export const addressOf = (entry: string) => onePerson(entry)?.address ?? entry;

/** Whether every entry is surely one person, so that they can be counted. */
export const isCountable = ({
  bcc,
  cc,
  to,
}: {
  readonly bcc: readonly string[];
  readonly cc: readonly string[];
  readonly to: readonly string[];
}) => [...to, ...cc, ...bcc].every((entry) => onePerson(entry) !== undefined);
