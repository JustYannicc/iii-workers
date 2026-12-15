// What connect keeps of who a service says signed in: only an identity in a shape it knows, holding
// no piece of any credential it came with and nothing that reads as a key. It imports nothing, so
// every sign-in path can use it.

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

/** Whether a text holds a piece of any credential, or anything that reads as a key. */
const leaks = (text: string, secrets: readonly string[]) =>
  looksLikeKey(text) || secrets.some((secret) => echoes(text, secret));

/**
 * An identity connect keeps only in a form it knows: an id of id characters, and a name that is an
 * email or a plain name, neither holding a piece of any credential it came with nor anything that
 * reads as a key. A name that fails is dropped for the id; an id that fails refuses the identity,
 * since a key may be hidden in it and nothing is trimmed out of it.
 */
export const safeIdentity = (
  identity: { readonly id: string; readonly name: string },
  secrets: readonly string[]
): { readonly id: string; readonly name: string } | undefined => {
  if (!ID.test(identity.id) || leaks(identity.id, secrets)) {
    return undefined;
  }
  const named =
    (EMAIL.test(identity.name) || PLAIN_NAME.test(identity.name)) &&
    !leaks(identity.name, secrets);
  return named ? identity : { id: identity.id, name: identity.id };
};
