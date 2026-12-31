// Which notes never go to the title model. A wrong "yes" costs a note its generated title and
// nothing else, so every rule here errs towards keeping the note.

/** Words that say a password, a code or a key is near, wherever they stand in a compound. */
const SECRET_WORDS =
  /passwor[dt]|pass[ -]?(?:code|phrase|key)|passwd|kennw[oö]rt|geheimzahl|zugangs(?:code|daten)|login ?daten|entsperr|mot de passe|contraseña|palavra[ -]passe|parola d.ordine|credential|api[ -]?(?:key|schlüssel|token)|(?:private|secret|access|recovery|backup|license|licence)[ -](?:key|code|phrase)s?|(?:wiederherstellungs|sicherheits|lizenz)[ -]?(?:schlüssel|code)|seed[ -]?(?:phrase|words)/iu;

/** The same for words too short to look for inside others. */
const SHORT_SECRET_WORDS =
  /(?<![\p{L}\p{N}])(?:pw|pwd|pin|puk|tan|otp|2fa|cvv|cvc|token|secret|senha)(?![\p{L}\p{N}])/iu;

/** "Code 482 913", "the code for the parcel box is 4711": the number can stand well after it. */
const CODE_WITH_DIGITS = /codes?(?!\p{L})\D{0,80}\d(?:[ -]?\d){2,}/iu;

/** A card, an account or a long code: twelve digits or more in a row. */
const LONG_NUMBER = /\d(?:[ .-]?\d){11,}/u;

/** An app password as some services show it: four groups of four small letters. */
const APP_PASSWORD = /(?<!\p{L})[a-z]{4}(?: [a-z]{4}){3}(?!\p{L}| \p{L})/u;

const KEY_BLOCK = /-----BEGIN |\bssh-(?:rsa|ed25519) /u;

/** What a word can have around it without being part of it. */
const AROUND = /^[\s"'“”„‘’«»()[\]{}<>.,;:]+|[\s"'“”„‘’«»()[\]{}<>.,;:!?…]+$/gu;

const kindsIn = (word: string) =>
  [/\p{Ll}/u, /\p{Lu}/u, /\p{N}/u, /[!#$%^&*+=_~?|\\]/u].filter((kind) =>
    kind.test(word)
  ).length;

/** A word no language has: letters, digits and signs mixed, or long with digits in it. */
const looksMade = (word: string) => {
  const bare = word.replaceAll(AROUND, "");
  return (
    (bare.length >= 8 && kindsIn(bare) >= 3) ||
    (bare.length >= 16 && /\p{L}/u.test(bare) && /\p{N}/u.test(bare))
  );
};

/** Whether a note may hold a password, a code or a key. */
export const mayHoldSecret = (text: string): boolean => {
  const plain = text.normalize("NFC");
  return (
    SECRET_WORDS.test(plain) ||
    SHORT_SECRET_WORDS.test(plain) ||
    CODE_WITH_DIGITS.test(plain) ||
    LONG_NUMBER.test(plain) ||
    APP_PASSWORD.test(plain) ||
    KEY_BLOCK.test(plain) ||
    plain.split(/\s+/u).some(looksMade)
  );
};
