// The addresses a sign-in through an OAuth client may send people back to. The person who approves one
// judges by it alone, so it is given just as a browser writes it out: a host with other letters than
// plain ones in its xn-- form, and nothing before the host that could pass for it.
import { Schema } from "effect";

/** Where plain http stays on the person's own machine. */
const OWN_MACHINE: ReadonlySet<string> = new Set([
  "127.0.0.1",
  "[::1]",
  "localhost",
]);

/** What a new address has to be, for the caller and for the person who reads why a call is refused. */
export const WRITTEN_OUT =
  "a new address is https, or http on localhost, and written as a browser has it: only plain letters and signs, a host with others in its xn-- form, no user name before the host";

/** Whether an address is one somebody can judge by reading it. */
export const isWrittenOut = (address: string) => {
  if (!URL.canParse(address)) {
    return false;
  }
  const { hostname, href, password, protocol, username } = new URL(address);
  return (
    // A browser adds the slash of an address that is a host alone.
    (href === address || href === `${address}/`) &&
    username === "" &&
    password === "" &&
    (protocol === "https:" ||
      (protocol === "http:" && OWN_MACHINE.has(hostname)))
  );
};

export const WrittenOut = Schema.String.check(
  Schema.makeFilter((address: string) => isWrittenOut(address) || WRITTEN_OUT)
);

/** Characters that are no plain letter or sign. */
const UNUSUAL = /[^\u0020-\u007E]/u;

/** An address Zendesk has, as a browser writes it out where it holds other letters than plain ones. */
export const writtenOut = (address: string) =>
  UNUSUAL.test(address) && URL.canParse(address)
    ? new URL(address).href
    : address;
