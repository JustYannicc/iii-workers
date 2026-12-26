// Which addresses a formula has, and whether it says all of each. Google asks the address in IMAGE and in
// the IMPORT functions by itself when the spreadsheet is opened, so what is put into it from cells goes
// along; HYPERLINK's waits for a click. An address the formula puts together from cells is known only up
// to where the first of them comes in: before the end of its host, nobody can say where it goes.
// https://support.google.com/docs/answer/3093333 https://support.google.com/docs/answer/3093313
import { formulaIn, LONGEST_FORMULA, PART, staysInside } from "./formulas.ts";
import { isOddLink, judgedOf } from "./links.ts";

/** Google's functions with an address as their first argument, which they ask by themselves. */
const ASKED: ReadonlySet<string> = new Set([
  "IMAGE",
  "IMPORTDATA",
  "IMPORTFEED",
  "IMPORTHTML",
  "IMPORTRANGE",
  "IMPORTXML",
]);
const LINK = "HYPERLINK";
/** Goes to Google's own model, whatever is in it. */
const MODEL = "AI";
/** Put in their place, to see whether everything else in the formula is known. */
const KNOWN = "UNARY_PERCENT";

/** How much of its addresses a formula says, the least of them all. */
export type Goes =
  /** All of each. */
  | "written"
  /** Their hosts, with something from the sheet behind one. */
  | "cells_along"
  /** Not where one leads, or it has a function that is not known. */
  | "unknown";

export interface FormulaAddresses {
  readonly goes: Goes;
  /** Whether it has a link that waits for a click. */
  readonly isLink: boolean;
  /**
   * Those to say beside the formula: with something odd about them, or put together from pieces, so that
   * they do not stand in it as they are. Each as it is judged: with http:// where Google puts that before it.
   */
  readonly toSay: readonly string[];
}

interface Token {
  /** Where the bracket it opens is closed, by its place among all tokens. */
  readonly closesAt: number | undefined;
  /** How many brackets are open around it. */
  readonly depth: number;
  readonly name: string;
  readonly place: number;
  /** What a text in quotes says. */
  readonly said: string | undefined;
  readonly text: string;
}

const OPENS = new Set("([{".split(""));
const CLOSES = new Set(")]}".split(""));

const tokensOf = (formula: string): readonly Token[] => {
  const tokens: Omit<Token, "closesAt">[] = [];
  let depth = 0;
  for (const { 0: text, groups } of formula.slice(1).matchAll(PART)) {
    const { mark = "", name = "", space, value = "" } = groups ?? {};
    if (space !== undefined) {
      continue;
    }
    if (CLOSES.has(mark)) {
      depth -= 1;
    }
    tokens.push({
      depth,
      name: name.toUpperCase(),
      place: tokens.length,
      said: value.startsWith('"')
        ? value.slice(1, -1).replaceAll('""', '"')
        : undefined,
      text,
    });
    if (OPENS.has(mark)) {
      depth += 1;
    }
  }
  // From the end, so that each bracket finds the next one that closes its depth.
  const closing = new Map<number, number>();
  return tokens
    .toReversed()
    .map((token) => {
      if (token.text === ")") {
        closing.set(token.depth, token.place);
      }
      return {
        ...token,
        closesAt: token.text === "(" ? closing.get(token.depth) : undefined,
      };
    })
    .toReversed();
};

/** The parts between the marks at the outermost depth. */
const partedBy = (tokens: readonly Token[], marks: ReadonlySet<string>) => {
  const outermost = tokens[0]?.depth ?? 0;
  const parts: Token[][] = [[]];
  for (const token of tokens) {
    if (token.depth === outermost && marks.has(token.text)) {
      parts.push([]);
    } else {
      parts.at(-1)?.push(token);
    }
  }
  return parts;
};
const ARGUMENTS = new Set([",", ";"]);
const JOINS = new Set(["&"]);
const JOINING = new Set(["CONCAT", "CONCATENATE"]);

/** Brackets deeper than this are not looked into: what is in them counts as unknown. */
const DEEPEST = 20;

/** The texts an expression puts together, one after the other; undefined for what the sheet decides. */
const piecesOf = (
  tokens: readonly Token[],
  level = 0
): readonly (string | undefined)[] => {
  const terms = partedBy(tokens, JOINS);
  if (terms.length > 1) {
    return terms.flatMap((term) => piecesOf(term, level));
  }
  const [first, second] = tokens;
  if (first === undefined || level > DEEPEST) {
    return [undefined];
  }
  if (tokens.length === 1) {
    return [first.said];
  }
  const isJoined = JOINING.has(first.name) && second?.text === "(";
  const start = isJoined ? 1 : 0;
  const closesAt = tokens[start]?.closesAt;
  // The bracket that closes it is the last of them, not one before another call.
  if (closesAt === undefined || closesAt !== tokens.at(-1)?.place) {
    return [undefined];
  }
  const inside = tokens.slice(start + 1, -1);
  return isJoined
    ? partedBy(inside, ARGUMENTS).flatMap((each) => piecesOf(each, level + 1))
    : piecesOf(inside, level + 1);
};

const isAddressed = ({ name }: Token) => ASKED.has(name) || name === LINK;

/** The first argument of each call of these functions, by the function; of one too deep inside, nothing. */
const firstArguments = (tokens: readonly Token[]) =>
  tokens.flatMap((token, at) => {
    const { depth, name } = token;
    const bracket = tokens[at + 1];
    if (!isAddressed(token) || bracket?.text !== "(") {
      return [];
    }
    const [first = []] =
      depth > DEEPEST
        ? []
        : partedBy(tokens.slice(at + 2, bracket.closesAt), ARGUMENTS);
    return [{ first, name }];
  });

/**
 * An address up to where its host has ended, so that nothing behind it changes where it goes. Without a
 * scheme Google puts http:// before it. A second scheme behind the first ends no host.
 */
const HOST_IS_WRITTEN =
  /^(?:[a-z][a-z\d+.-]*:\/\/|(?![^\s/?#\\]*:\/))[^\s/?#\\]+[/?#]/iu;
const IS_WEB = /^\s*[a-z][a-z\d+.-]*:\/\/\S/iu;

const readAddress = (name: string, first: readonly Token[]) => {
  const pieces = piecesOf(first);
  const open = pieces.indexOf(undefined);
  const written = (open === -1 ? pieces : pieces.slice(0, open)).join("");
  // IMPORTRANGE takes a spreadsheet's id as well, which is no address.
  const isAddress =
    written !== "" && (name !== "IMPORTRANGE" || IS_WEB.test(written));
  // A place in the same spreadsheet stays there, whatever follows.
  const isInside = written.startsWith("#");
  let goes: Goes = "written";
  if (open !== -1 && !isInside) {
    goes =
      isAddress && HOST_IS_WRITTEN.test(written) ? "cells_along" : "unknown";
  }
  return {
    goes,
    // Where its host stands in one text, the formula says it as it is.
    isPutTogether:
      isAddress &&
      !isInside &&
      goes !== "unknown" &&
      first.length > 1 &&
      !HOST_IS_WRITTEN.test(pieces[0] ?? ""),
    written: isAddress && goes !== "unknown" ? written : undefined,
  };
};

/** Whether every function in it is one of Google's, those with an address and its model among them. */
const isKnown = (formula: string) =>
  staysInside(
    formula.slice(0, 1) +
      Array.from(formula.slice(1).matchAll(PART), ({ 0: text, groups }) => {
        const name = groups?.name?.toUpperCase() ?? "";
        const isCalled =
          /^[A-Za-z]+$/u.test(text) && (ASKED.has(name) || name === MODEL);
        return isCalled ? KNOWN : text;
      }).join("")
  );

const UNREAD: FormulaAddresses = { goes: "unknown", isLink: false, toSay: [] };

const LEAST_FIRST = ["unknown", "cells_along", "written"] as const;

/** The addresses in what is typed into a cell; undefined for what is no formula. */
export const addressesOf = (typed: string): FormulaAddresses | undefined => {
  const formula = formulaIn(typed);
  if (formula === undefined) {
    return undefined;
  }
  if (formula.length > LONGEST_FORMULA) {
    return UNREAD;
  }
  const tokens = tokensOf(formula);
  const calls = firstArguments(tokens);
  const read = calls.map(({ first, name }) => ({
    ...readAddress(name, first),
    first,
  }));
  // A text in one that was read says nothing more than the whole.
  const inRead = new Set(
    read.flatMap(({ first, written }) => (written === undefined ? [] : first))
  );
  const all = new Set(
    isKnown(formula) ? read.map(({ goes }) => goes) : ["unknown"]
  );
  const odd = [
    ...read.flatMap(({ written }) => (written === undefined ? [] : [written])),
    // One that stands anywhere else in it may be asked as well.
    ...tokens.flatMap((token) =>
      token.said !== undefined && IS_WEB.test(token.said) && !inRead.has(token)
        ? [token.said]
        : []
    ),
  ].filter(isOddLink);
  const toSay = new Set([
    ...read.flatMap(({ isPutTogether, written }) =>
      isPutTogether && written !== undefined ? [written] : []
    ),
    ...odd,
  ]);
  return {
    goes: LEAST_FIRST.find((each) => all.has(each)) ?? "written",
    isLink: calls.some(({ name }) => name === LINK),
    toSay: [...new Set([...toSay].map(judgedOf))],
  };
};
