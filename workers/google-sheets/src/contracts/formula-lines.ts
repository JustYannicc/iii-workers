// The line a person approves for formulas typed into cells: each that may send cells away whole, where
// its address leads, and whether the formula says that at all.
import { addressesOf } from "google-suite/formula-addresses";
import type { Goes } from "google-suite/formula-addresses";
import { linkSaid } from "google-suite/links";
import { between } from "google-suite/words";
import {
  approvalLine,
  asAddresses,
  count,
  cut,
  elseTotals,
  exact,
  exactList,
  joined,
  line,
  named,
  nothing,
  shorter,
} from "person-approval/line";
import type { Said } from "person-approval/line";

import { reachingFormulas } from "./shared.ts";
import type { WrittenRows } from "./shared.ts";

/** How many of some formulas something is so for: `it`, `them` or `2 of them`. */
const whichOf = (many: number, all: number) => {
  if (many < all) {
    return { of: line`${many} of the addresses`, them: line`${many} of them` };
  }
  return all === 1
    ? { of: line`its address`, them: line`it` }
    : { of: line`their addresses`, them: line`them` };
};

/** What stands in brackets behind some formulas; nothing where each says all of its address. */
const caution = (formulas: readonly string[]): readonly Said[] => {
  const goes = formulas.map((formula) => addressesOf(formula)?.goes);
  const manyOf = (one: Goes) => goes.filter((each) => each === one).length;
  const unknown = manyOf("unknown");
  const along = manyOf("cells_along");
  const which = whichOf(unknown, formulas.length);
  const withCells = whichOf(along, formulas.length);
  return [
    ...(unknown === 0
      ? []
      : [
          shorter(
            line`where to isn't written in ${which.them}, so nobody can judge that`,
            line`where to can't be judged${formulas.length === 1 ? nothing : line` in ${which.them}`}`
          ),
        ]),
    ...(along === 0
      ? []
      : [
          shorter(
            line`cells are put into ${withCells.of}`,
            line`cells in ${withCells.of}`
          ),
        ]),
  ];
};
const inBrackets = (said: readonly Said[]) =>
  said.length === 0 ? nothing : line` (${joined(said)})`;

/** That formulas may send cells away, and what has to be known of where to. */
const sending = (formulas: readonly string[]): Said => {
  const cautions = caution(formulas);
  const plain = line`, which may send cells out${inBrackets(cautions)}`;
  const goes = new Set(formulas.map((each) => addressesOf(each)?.goes));
  // Beside many cells there is little room, so where it is the same of all of them it is said in one.
  if (goes.size === 1 && goes.has("cells_along")) {
    return shorter(
      plain,
      plain,
      line`, may send out cells in ${whichOf(formulas.length, formulas.length).of}`
    );
  }
  return goes.size === 1 && goes.has("unknown")
    ? shorter(plain, plain, line`, may send cells out, nobody can judge where`)
    : plain;
};

/** Whether a cell has a link, which waits for a click. */
const isLink = (cell: string) =>
  /hyperlink/iu.test(cell) && addressesOf(cell)?.isLink === true;

const plural = (formulas: readonly string[]) =>
  formulas.length === 1 ? nothing : line`s`;

/** The addresses to say beside some formulas, each once. */
const toSayOf = (formulas: readonly string[]) => [
  ...new Set(formulas.flatMap((each) => addressesOf(each)?.toSay ?? [])),
];
const withAddresses = (addresses: readonly string[]) =>
  addresses.length === 0
    ? nothing
    : line`. With the address${addresses.length === 1 ? nothing : line`es`} ${joined(addresses.map(linkSaid))}`;

/**
 * Every cell, or, where they do not fit, how many there are. What always stands: a formula that may send
 * cells away, whole, and of every formula what is odd about an address in it.
 */
export const typedLine = (input: {
  readonly account?: string;
  readonly major_dimension?: "COLUMNS" | "ROWS";
  readonly range: string;
  readonly rows: typeof WrittenRows.Type;
  readonly spreadsheet_title: string;
}) => {
  const actsFor = { account: input.account };
  const formulas = reachingFormulas(input.rows);
  const reached = new Set(formulas);
  const cells = input.rows
    .flat()
    .flatMap((cell) =>
      cell === null || reached.has(String(cell)) ? [] : [String(cell)]
    );
  const links = cells.filter(isLink);
  const others = cells.filter((cell) => !isLink(cell));
  const reaching =
    formulas.length === 0
      ? []
      : [
          line`the formula${plural(formulas)} ${exactList(formulas)}${sending(formulas)}`,
        ];
  const fetched = toSayOf(formulas);
  const clicked = toSayOf(links);
  const where = (sheet: Said) =>
    line`Type into ${exact(input.range)} ${sheet} ${exact(input.spreadsheet_title)}, over what is there${input.major_dimension === "COLUMNS" ? line`, column by column` : nothing}`;
  const listed = [
    ...reaching,
    ...(links.length === 0
      ? []
      : [
          line`the link${plural(links)} ${exactList(links)}${inBrackets(caution(links))}`,
        ]),
    ...(others.length === 0 ? [] : [joined(others.map(cut))]),
  ];
  const linksCaution = caution(links);
  const always = [
    ...reaching,
    ...(linksCaution.length === 0
      ? []
      : [line`${count(links.length, "link")}${inBrackets(linksCaution)}`]),
  ];
  return elseTotals(
    approvalLine(
      line`${where(line`of the Google Sheet`)}: ${between(listed, line`; `)}${withAddresses([...new Set([...fetched, ...clicked])])}`,
      actsFor
    ),
    {
      actsFor,
      always: line`${where(line`in Sheet`)}${always.length === 0 ? nothing : line`: ${between(always, line`; `)}`}${withAddresses(fetched)}`,
      parts: [
        named(links, "link"),
        // Those with something odd about them are named before anything else.
        asAddresses(named(clicked, "link address", "link addresses")),
        named(
          others,
          formulas.length + links.length === 0 ? "cell" : "other cell"
        ),
      ],
    }
  );
};
