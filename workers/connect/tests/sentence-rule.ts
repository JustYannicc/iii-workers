// What a sentence the page says never holds, since its reader is the person and not whoever runs
// the server: no worker's name, nothing of how the server keeps things, and no secret's name.

/** What a `${…}` in a template, and a row's name in a test, reads as. */
export const NAME = "Cloudflare DNS";

/** What the server is made of, never said to the person. */
const MACHINERY =
  /\b(?:engines?|readmes?|tokens?|stor(?:e|es|ed|ing)|cop(?:y|ies)|regist(?:er|ered|ration)|web[- ]sessions?|workers?|pkce)\b/iu;

/** "connect" as the page uses the verb; anything else is connect the worker. */
const CONNECT_AS_A_VERB = new RegExp(
  String.raw`\b(?:to|you|and|then|can|cannot|can't) connect\b|\bconnect (?:it|one|them|an account|the saved key|${NAME})\b|^connect$`,
  "giu"
);
const CONNECT_THE_WORKER = /\bconnect(?:['’]s)?\b/iu;

/** A secret's name as it is kept: capitals with an underscore at one end. */
const SECRET_NAME = /\b[A-Z][A-Z0-9]*_|_[A-Z][A-Z0-9]+\b/u;

/** Which rule a sentence breaks, or none. */
export const brokenRule = (sentence: string): string | undefined => {
  if (MACHINERY.test(sentence)) {
    return "machinery";
  }
  if (CONNECT_THE_WORKER.test(sentence.replaceAll(CONNECT_AS_A_VERB, ""))) {
    return "connect";
  }
  return SECRET_NAME.test(sentence) ? "secret name" : undefined;
};
