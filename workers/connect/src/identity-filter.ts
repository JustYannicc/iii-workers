// What connect keeps of who a service says signed in: only an identity in a shape it knows, holding
// no piece of any credential it came with even when an id can look like a key.

/** The shortest piece of a key that, found in an answer, counts as the key echoed back. */
const ECHO = 8;

/** Letters and digits only, in lowercase: a key echoed with its case or separators changed. */
const folded = (text: string) =>
  text.toLowerCase().replaceAll(/[^a-z0-9]/gu, "");

/** A run that reads as a key: long, unbroken, with capitals, small letters and digits in it. */
const KEY_LIKE = /[A-Za-z0-9_+/=]{24,}/gu;

const looksLikeKey = (text: string) =>
  (text.match(KEY_LIKE) ?? []).some(
    (run) => /[A-Z]/u.test(run) && /[a-z]/u.test(run) && /\d/u.test(run)
  );

/** Whether any piece of the key, however short a part of it, is in the text, case and separators aside. */
const echoes = (text: string, key: string) => {
  const inText = folded(text);
  const inKey = folded(key);
  // A key shorter than a piece counts as echoed only whole.
  if (inKey.length < ECHO) {
    return inKey !== "" && inText.includes(inKey);
  }
  for (let at = 0; at + ECHO <= inKey.length; at += 1) {
    if (inText.includes(inKey.slice(at, at + ECHO))) {
      return true;
    }
  }
  return false;
};

/** An id as services give them: a number, a uuid, a login, an email or a dotted name. */
const ID = /^[A-Za-z0-9][\w.:@+|-]{0,127}$/u;

/** An email address. */
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}$/u;

/** A name a person goes by: letters and digits with spaces and the punctuation names have. */
const PLAIN_NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._'\u2019@+-]{0,63}$/u;

/** Who a service says signed in: a stable id, what it calls them, and their email where it says one. */
export interface Identity {
  readonly email?: string;
  readonly id: string;
  readonly name: string;
}

/** Whether a text is an email address and nothing else. */
export const isEmail = (text: string): boolean => EMAIL.test(text);

/** Only a declared opaque id may look like a key. Neither field may echo a credential. */
const leaks = (text: string, secrets: readonly string[], opaqueId = false) =>
  (!opaqueId && looksLikeKey(text)) ||
  secrets.some((secret) => echoes(text, secret));

/**
 * A name that fails is dropped for the id, and an email that fails is left out. An id that fails
 * refuses the whole identity.
 */
export const safeIdentity = (
  identity: Identity,
  secrets: readonly string[],
  opaqueId = false
): Identity | undefined => {
  if (!ID.test(identity.id) || leaks(identity.id, secrets, opaqueId)) {
    return undefined;
  }
  const named =
    (EMAIL.test(identity.name) || PLAIN_NAME.test(identity.name)) &&
    !leaks(identity.name, secrets);
  const { email, id, name } = identity;
  const kept = { id, name: named ? name : id };
  return email === undefined || !EMAIL.test(email) || leaks(email, secrets)
    ? kept
    : { ...kept, email };
};
