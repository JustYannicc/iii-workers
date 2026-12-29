// The login a relay adds to what it sends, and the look for it in what comes back.
import { Option, Redacted } from "effect";

/** A shorter one is no token of a Git host's, and would be found in everything. */
const SHORTEST = 8;
const PLAIN = /^[\u0021-\u007E]+$/u;

/** Holds the token in its functions alone, so nothing that prints it shows one. */
export interface Login {
  /** The value of Authorization. */
  readonly header: () => string;
  readonly isIn: (bytes: Buffer) => boolean;
  /** How many bytes at the end of `bytes` could be its start. */
  readonly mayStartIn: (bytes: Buffer) => number;
}

/** The longest start of `form` that `bytes` ends with. */
const startOf = (form: Buffer, bytes: Buffer) => {
  let length = Math.min(bytes.length, form.length - 1);
  while (
    length > 0 &&
    !bytes.subarray(bytes.length - length).equals(form.subarray(0, length))
  ) {
    length -= 1;
  }
  return length;
};

/** None for what cannot be a token. */
export const loginOf = (
  user: string,
  token: Redacted.Redacted
): Option.Option<Login> => {
  const text = Redacted.value(token).trim();
  if (text.length < SHORTEST || !PLAIN.test(text)) {
    return Option.none();
  }
  const basic = Buffer.from(`${user}:${text}`).toString("base64");
  const forms = [Buffer.from(text), Buffer.from(basic)];
  return Option.some({
    header: () => `Basic ${basic}`,
    isIn: (bytes) => forms.some((form) => bytes.includes(form)),
    mayStartIn: (bytes) =>
      Math.max(...forms.map((form) => startOf(form, bytes))),
  });
};
