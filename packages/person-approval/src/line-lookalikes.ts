// For a worker's tests, through `person-approval/testing`: whether a line says it when an address in
// the call has a letter of another alphabet. Each address of the calls a test gives gets one, in its
// host, and the line then has to name it. So a field that is shown with `exact` fails here.
import { Option, Schema } from "effect";
import type { FunctionSpec } from "iii-effect/contract";

import { REFUSED } from "./line-asked.ts";

type Json = typeof Schema.Json.Type;
const isText = Schema.is(Schema.String);
const isList = Schema.is(Schema.Array(Schema.Json));
const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));
const jsonOf = Schema.decodeUnknownSync(Schema.Json);

/** Plain letters, each with the Cyrillic one that is drawn like it. */
const ALIKE: ReadonlyMap<string, string> = new Map([
  ["a", "\u0430"],
  ["c", "\u0441"],
  ["e", "\u0435"],
  ["i", "\u0456"],
  ["o", "\u043E"],
  ["p", "\u0440"],
  ["s", "\u0455"],
  ["x", "\u0445"],
  ["y", "\u0443"],
]);

/** What stands before the host of a mail or web address, and the host. */
const ADDRESS =
  /^(?<before>[^\s@]+@|[a-z][a-z\d+.-]*:\/\/)(?<host>[^\s@/?#]+)/iu;
/** Where a line says that an address among many is odd: `(1 ODD)`, `(1 WITH ODD LETTERS)`, `ODD: `. */
const COUNTED = / \(\d+ (?:WITH )?ODD\b| ODD: /u;

/** An address with one letter of its host swapped, and that letter; undefined for any other text. */
const swapped = (text: string, isHost: boolean) => {
  const { before = "", host } =
    ADDRESS.exec(text)?.groups ?? (isHost ? { host: text } : {});
  const at = host?.search(/[aceiopsxy]/iu) ?? -1;
  const letter = ALIKE.get(host?.charAt(at).toLowerCase() ?? "");
  if (host === undefined || letter === undefined) {
    return;
  }
  const start = before.length + at;
  return {
    letter,
    text: `${text.slice(0, start)}${letter}${text.slice(start + 1)}`,
  };
};

interface Swap {
  /** The whole call with that one letter in it. */
  readonly call: Json;
  readonly letter: string;
  readonly path: string;
}

/** Each address in a value swapped by itself; `hosts` are the paths of fields that hold a bare host. */
const swapsIn = (
  value: Json,
  hosts: ReadonlySet<string>,
  path = "",
  put: (value: Json) => Json = (whole) => whole
): readonly Swap[] => {
  if (isText(value)) {
    const swap = swapped(value, hosts.has(path));
    return swap === undefined
      ? []
      : [{ call: put(swap.text), letter: swap.letter, path }];
  }
  if (isList(value)) {
    // The first and the last stand for all: a line says every one of a list alike.
    return value.flatMap((each, at) =>
      at === 0 || at === value.length - 1
        ? swapsIn(each, hosts, `${path}[]`, (next) => put(value.with(at, next)))
        : []
    );
  }
  return isObject(value)
    ? Object.entries(value).flatMap(([name, each]) =>
        swapsIn(each, hosts, path === "" ? name : `${path}.${name}`, (next) =>
          put(Object.fromEntries([...Object.entries(value), [name, next]]))
        )
      )
    : [];
};

export interface Addresses<I, O, E> {
  /** Calls that hold every address the function takes, among them one that names too many to fit. */
  readonly calls: readonly NoInfer<I>[];
  readonly contract: FunctionSpec<I, O, E>;
  /** The fields that need no word, by their path (`files[].url`), each with why. */
  readonly held?: Readonly<Record<string, string>>;
  /** The fields that hold a host alone, by their path: `domain`. */
  readonly hosts?: readonly string[];
  /** The line of a call, as the worker's describe function answers it. */
  readonly lineOf: (input: NoInfer<I>) => Promise<string>;
}

/**
 * What is wrong: an address whose line does not say that a letter of it is another one, neither by its
 * name nor, where that has no room, in a count (`40 invited (1 ODD)`), one whose call
 * is refused then, or calls without any address. Mail and web addresses are found by themselves.
 */
export const unmarkedAddresses = async <I extends object, O, E>({
  calls,
  contract,
  held = {},
  hosts = [],
  lineOf,
}: Addresses<I, O, E>): Promise<string[]> => {
  const encode = Schema.encodeSync(contract.input, { disableChecks: true });
  const decode = Schema.decodeUnknownOption(contract.input);
  const swaps = calls.flatMap((call) =>
    swapsIn(jsonOf(encode(call)), new Set(hosts))
  );
  const found = new Set(swaps.map(({ path }) => path));
  const problems = await Promise.all(
    swaps.map(async ({ call, letter, path }) => {
      if (held[path] !== undefined) {
        return;
      }
      const input = Option.getOrUndefined(decode(call));
      const line = input === undefined ? REFUSED : await lineOf(input);
      if (line.startsWith(REFUSED)) {
        return `a call with another letter in ${path} is refused. Fix: room for what its line says of it, or held with why it is refused`;
      }
      return line.includes(`CYRILLIC ${letter}`) || COUNTED.test(line)
        ? undefined
        : `the line does not say that ${path} has another letter in it. Fix: address(…) for it, addressList(…) for several, asAddresses(named(…)) in totals`;
    })
  );
  return [
    ...new Set([
      ...problems.filter((problem) => problem !== undefined),
      ...[...Object.keys(held), ...hosts].flatMap((path) =>
        found.has(path) ? [] : [`no call has an address in ${path}`]
      ),
      ...(found.size === 0 ? ["no call has an address"] : []),
    ]),
  ].map((problem) => `${contract.id}: ${problem}`);
};
