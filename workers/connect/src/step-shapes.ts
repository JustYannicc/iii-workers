// The shapes a sign-in a worker drives is made of, shared by the contract the worker implements
// (worker-steps.ts) and the one connect's page calls (contracts.ts): limits, the sign-in's id, a
// field asked, an expiry, a tab of iii's browser. Schemas only, so a page that bundles connect's
// contracts carries nothing that runs.
import * as Schema from "effect/Schema";

import { slug } from "./service-contract.ts";

/** The most fields one step asks for. */
export const MOST_ASKED = 4;
/** The longest answer a person gives to one asked field. */
export const MOST_ANSWER = 512;
/** The longest QR payload a step may send, in characters. */
export const MOST_QR = 2048;
/**
 * The most UTF-8 bytes of a QR payload connect's page draws: the most that still encodes small
 * enough (version 13 at error correction M) to give each module about 3 pixels in the page's
 * 224-pixel box, which a phone scans. A larger one is never drawn.
 */
export const MOST_QR_BYTES = 331;

/** How many UTF-8 bytes a text takes. */
export const bytesOf = (text: string): number =>
  new TextEncoder().encode(text).length;
/** The longest code a step shows. */
export const MOST_CODE = 16;
/** The longest label, name or reason a step gives. */
export const MOST_TEXT = 200;
/** The longest refusal a step gives, as plain words. */
export const MOST_WHY = 300;
/** The longest value of an input another way to sign in hands the next step. */
export const MOST_CHOICE = 64;

export const Text = (most: number, description: string) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(most)).annotate(
    { description }
  );

/** A QR payload connect's page draws: at most MOST_QR_BYTES bytes of UTF-8. */
export const DrawnQr = Text(MOST_QR, "What the QR code holds.").check(
  Schema.makeFilter((data) => bytesOf(data) <= MOST_QR_BYTES, {
    description: `At most ${MOST_QR_BYTES} bytes of UTF-8.`,
  })
);

/** The id connect and the worker name one sign-in in progress by. */
export const SignInId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/u)
).annotate({ description: "The sign-in in progress, as the worker named it." });

/** When what a step shows stops working, as ISO 8601. */
export const ExpiresAt = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/u)
).annotate({ description: "When it stops working, ISO 8601 in UTC." });

/** One field a step asks the person for. */
export const AskedField = Schema.Struct({
  kind: Schema.Literals(["text", "password", "phone", "code"]).annotate({
    description:
      "How the page asks: a password is never shown again or logged; a phone number and a code get their own keyboards.",
  }),
  label: Text(MOST_TEXT, "What the person is asked, such as Phone number."),
  name: slug("What the answer comes back under, such as phone."),
});

/** A tab of iii's browser, as the browser names it. */
export const TabId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{1,128}$/u)
).annotate({
  description:
    "A tab of iii's browser, by the session id the browser gave it: the page opens it in iii's Browser panel, never anywhere else.",
});

/** Answers to asked fields, at most as many as a step asks for. */
export const Answers = Schema.Record(
  slug("An asked field's name."),
  Schema.String.check(Schema.isMaxLength(MOST_ANSWER)).annotate({
    description: "The secret answer to one sign-in field.",
    writeOnly: true,
  })
).check(
  Schema.makeFilter((answers) => Object.keys(answers).length <= MOST_ASKED, {
    description: `At most ${MOST_ASKED} answers.`,
  })
);

/**
 * Another way to sign in that the person may pick in place of what is shown, such as a code
 * typed on the phone in place of a QR code scanned with it: a label, and the input the next step
 * takes for it.
 */
export const Instead = Schema.Struct({
  input: Schema.Record(
    slug("An input's name."),
    Text(MOST_CHOICE, "What the next step takes under that name.")
  ).check(
    Schema.makeFilter(
      (input) => {
        const count = Object.keys(input).length;
        return count >= 1 && count <= MOST_ASKED;
      },
      { description: `One to ${MOST_ASKED} inputs.` }
    )
  ),
  label: Text(MOST_TEXT, "What the button says, such as Use a code instead."),
});
