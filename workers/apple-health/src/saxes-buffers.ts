// What saxes holds while it reads, checked against the caps in limits.ts after every piece of XML
// it is handed, so no buffer of it grows past a cap between two tags. saxes 6.0.0 (pinned exactly)
// keeps them in fields its types call private; they are found by name, and a saxes that keeps
// them elsewhere is refused rather than left unchecked.
import {
  attributeTooLarge,
  MAX_ATTRIBUTE,
  MAX_ATTRIBUTES,
  MAX_TEXT,
  textTooLarge,
  tooManyAttributes,
} from "./limits.ts";

/**
 * What saxes buffers: the characters of the token it is in (`text`: an attribute value, comment,
 * CDATA section, DOCTYPE or processing instruction; text between tags only with a text handler,
 * which this reader never sets), a tag or attribute name (`name`), a processing instruction's
 * target (`piTarget`), an entity reference (`entity`), the attributes of the tag it is in
 * (`attribList`), and its state.
 */
interface SaxesBuffers {
  readonly attribList: readonly unknown[];
  readonly entity: string;
  readonly name: string;
  readonly piTarget: string;
  readonly state: number;
  readonly text: string;
}
/** The parser seen from outside, by a public field, so its private ones can be looked for. */
export interface Parsing {
  readonly position: number;
}

/** Whether the parser holds the fields `SaxesBuffers` names, as saxes 6.0.0 does. */
const hasBuffers = (parser: Parsing): parser is Parsing & SaxesBuffers =>
  "attribList" in parser &&
  Array.isArray(parser.attribList) &&
  "entity" in parser &&
  typeof parser.entity === "string" &&
  "name" in parser &&
  typeof parser.name === "string" &&
  "piTarget" in parser &&
  typeof parser.piTarget === "string" &&
  "state" in parser &&
  typeof parser.state === "number" &&
  "text" in parser &&
  typeof parser.text === "string";

/** saxes 6.0.0's states for text between tags, and for an attribute's value. */
const S_TEXT = 13;
const S_ATTRIBUTE_VALUE = new Set([39, 40, 41, 42]);

/**
 * Throws the cap's LimitExceededError when a buffer of the parser passed it. `sinceMarkup` is how
 * many characters were handed to the parser since the last tag or DOCTYPE ended: text between
 * tags, which saxes does not buffer without a text handler.
 */
export const checkBuffers = (parser: Parsing, sinceMarkup: number): void => {
  if (!hasBuffers(parser)) {
    // Fails closed: a saxes that keeps its buffers elsewhere would leave the caps unchecked.
    throw new Error("saxes no longer keeps the buffers this reader checks.");
  }
  if (parser.attribList.length > MAX_ATTRIBUTES) {
    throw tooManyAttributes();
  }
  if (
    parser.name.length > MAX_ATTRIBUTE ||
    parser.piTarget.length > MAX_ATTRIBUTE ||
    (S_ATTRIBUTE_VALUE.has(parser.state) && parser.text.length > MAX_ATTRIBUTE)
  ) {
    throw attributeTooLarge();
  }
  if (
    parser.text.length > MAX_TEXT ||
    parser.entity.length > MAX_TEXT ||
    (parser.state === S_TEXT && sinceMarkup > MAX_TEXT)
  ) {
    throw textTooLarge();
  }
};
