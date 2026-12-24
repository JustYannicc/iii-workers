// The shortened arguments of a held call as the console page shows them. Credentials are found by their
// names and their usual shapes, which cannot catch every one.
import { Predicate, Schema } from "effect";

import { HIDDEN, isCredential, visible } from "./decide/shown.ts";

/** Endings of names whose value is a credential, in lower case with nothing but letters and digits. */
const CREDENTIAL_NAME =
  /(?:password(?:s|confirm|confirmation)?|passwd|passcodes?|passphrase|secrets?|token|(?:access|api|auth|refresh)tokens|jwt|bearer|(?:access|account|api|client|decryption|deploy|encryption|license|master|private|secret|service|session|shared|signing|ssh)keys?|privatekeypem|(?:auth|backup|login|mfa|onetime|otp|pin|recovery|security|verification)codes?|auth|authorization|authheaders?|credentials?|cookies?)(?:hash|json|new|text|value)?$/u;
/** Names too short to look for at the end of another word ("bypass", "spin"). */
const SHORT_NAME = /^(?:otp|pass|pin|pw|pwd|totp)$/u;
/** Tried once for each run of digits, not at each digit: whoever makes a call picks its names. */
const DIGITS_AT_END = /(?<!\d)\d+$/u;

/** The most of a name to look at from its end, where it says what it is. */
const MOST_OF_NAME = 256;

const isCredentialName = (name: string) => {
  // A wide or an unseen character or an accent in a name does not make it another one. Accents go first:
  // putting many of them in order takes long.
  const spelled = name
    .replaceAll(/[\p{Default_Ignorable_Code_Point}\p{M}]/gu, "")
    .slice(-MOST_OF_NAME)
    .normalize("NFKC");
  const plain = spelled
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]/gu, "")
    .replace(DIGITS_AT_END, "");
  const lastWord =
    spelled
      .replaceAll(/(?<=[\p{Ll}\p{N}])(?=\p{Lu})/gu, " ")
      .split(/[^\p{L}\p{N}]+/u)
      .findLast((word) => word.replace(DIGITS_AT_END, "") !== "") ?? "";
  // A place in a list ("nextPageToken") opens nothing.
  return (
    (CREDENTIAL_NAME.test(plain) && !plain.endsWith("pagetoken")) ||
    SHORT_NAME.test(lastWord.toLowerCase().replace(DIGITS_AT_END, ""))
  );
};

/** A name with its value inside a text: `NAME=value`, `--name value`, `?name=value`, `"name": "value"`. */
const NAMED_VALUE =
  /(?<![\w.-])(?:-{1,2}(?<flag>[\w.-]{1,64})[ =]+|(?<name>[\w.-]{1,64})=|(?<quoted>[\w.-]{1,64})\\?["']\s{0,4}:\s{0,4}(?=\\?["']))(?=\\?["']?[^\s"'&\\])/gu;
/** A flag that turns something off ("--no-password") has no value after it. */
const isOff = (flag: string) => flag.startsWith("no-");
/** A flag that is a text of its own, its value the next one in the list. */
const FLAG = /^-{1,2}(?<flag>[\w.-]{1,64})$/u;

const namesOne = (text: string) =>
  Array.from(text.matchAll(NAMED_VALUE), ({ groups }) => {
    const flag = groups?.flag;
    return flag !== undefined && isOff(flag)
      ? ""
      : (flag ?? groups?.name ?? groups?.quoted ?? "");
  }).some(isCredentialName);

/** How a shortened text ends. */
const CUT_END = /…(?: \(shown in part, \d+ more characters\))?$/u;
/** How a credential starts, for a text that ends early. */
const CUT_CREDENTIAL =
  /(?:\b(?:sk|pk|rk)[-_]|\bgh[pousr]_|\bgithub_pat_|\bglpat-|\bxox[abeoprs]-|\bxapp-|\bnpm_|\btskey-|\bA[KS]IA|\bAIza|\bya29\.|(?<![\w-])eyJ|\b(?:[Bb]earer|BEARER|[Bb]asic|BASIC)\s{1,4}(?=\S*[\d+/=A-Z]))[^\s"'&]*$/u;
/** An address that ends in its password, or in its port. */
const CUT_ADDRESS = /:\/\/[^\s/:@]*:[^\s/@"'&]*$/u;
/** A name at the very end, with what is left of its value. */
const CUT_VALUE =
  /(?<![\w.-])(?<name>[\w.-]{1,64})["']?\s{0,4}[:=]\s{0,4}["']?[^\s"'&]*$/u;
/** The most of a cut text to look at from its end. */
const LOOKED_AT = 1024;

const isCutCredential = (text: string) => {
  const mark = CUT_END.exec(text);
  if (mark === null) {
    return false;
  }
  const end = text.slice(Math.max(0, mark.index - LOOKED_AT), mark.index);
  const name = CUT_VALUE.exec(end)?.groups?.name;
  return (
    CUT_CREDENTIAL.test(end) ||
    CUT_ADDRESS.test(end) ||
    (name !== undefined && isCredentialName(name))
  );
};

const holdsOne = (text: string) =>
  isCredential(text) || namesOne(text) || isCutCredential(text);

const MOST_DEPTH = 64;
const isList = Schema.is(Schema.Array(Schema.Json));
const isRecord = Schema.is(Schema.JsonObject);

/** A switch (`skip_auth: true`) is no credential. */
const hiddenValue = (value: Schema.Json) =>
  Predicate.isBoolean(value) || Predicate.isNull(value) ? value : HIDDEN;

/** Whether an object is a name and its value: `{ name: "x-api-key", value: "…" }`. */
const isNamedPair = (value: Schema.JsonObject) =>
  Object.entries(value).some(
    ([at, name]) =>
      /^(?:field|header|key|name)$/iu.test(at) &&
      Predicate.isString(name) &&
      isCredentialName(name)
  );
const isPairValue = (name: string) => /^values?$/iu.test(name);

/** The value without what is, or looks like, a credential. */
const withoutCredentials = (value: Schema.Json, depth = 0): Schema.Json => {
  if (depth > MOST_DEPTH) {
    return "[cut: nested too deep]";
  }
  if (Predicate.isString(value)) {
    return holdsOne(value) ? HIDDEN : value;
  }
  if (isList(value)) {
    return value.map((item, index) => {
      const before = value[index - 1];
      const flag = Predicate.isString(before)
        ? FLAG.exec(before)?.groups?.flag
        : undefined;
      return flag !== undefined && !isOff(flag) && isCredentialName(flag)
        ? hiddenValue(item)
        : withoutCredentials(item, depth + 1);
    });
  }
  if (!isRecord(value)) {
    return value;
  }
  const isPair = isNamedPair(value);
  let hiddenNames = 0;
  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => {
      let shown = name;
      if (holdsOne(name) || name.startsWith(HIDDEN)) {
        // Numbered, so that two of them stay two.
        hiddenNames += 1;
        shown = `${HIDDEN} ${hiddenNames}`;
      }
      return [
        shown,
        isCredentialName(name) || (isPair && isPairValue(name))
          ? hiddenValue(item)
          : withoutCredentials(item, depth + 1),
      ];
    })
  );
};

/** The arguments as text, with every character a reader can't see written out. */
export const excerptText = (excerpt: Schema.Json) =>
  visible(JSON.stringify(withoutCredentials(excerpt), null, 2));
