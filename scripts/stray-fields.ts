// A write refuses a field it does not take (iii-effect's stray.ts), so one that is sent more has to say
// so (`takesMore`), or every such call fails. Who sends more is known by who calls, not by the
// contract: the engine adds its own fields to every delivery of an observer, whatever it observes (an
// event, a route, a tick, a hook), and iii's own workers call some functions by a name they know. So
// every target of `observe(…)` in a worker's source is followed to its contract, wherever that stands,
// and one that cannot be followed is named too. Which functions take more stands in a list as well,
// scripts/takes-more.json, so that a new one is seen for what it is: a call it misreads goes on. `schedule` and the other adapters observe with targets
// of their own, which say it. The engine's own SDK client is not looked at. Pure, so the rule is tested
// without a worker on disk; check-worker.ts reads the worker.
import type { Node, ObjectExpression } from "@babel/types";
import { Schema } from "effect";

import { isClosed } from "../packages/iii-effect/src/contract.ts";
import type { AnySpec } from "../packages/iii-effect/src/contract.ts";
import { strayOf } from "../packages/iii-effect/src/stray.ts";
import {
  bare,
  callsWithin,
  nameOf,
  nodesWithin,
  parseFile,
  stringOf,
  UnparsedError,
} from "./source-tree.ts";
import { isCalledByStock } from "./stock-workers.ts";

interface Contract {
  /** The name `src/contracts.ts` exports it under. */
  readonly exported: string;
  readonly spec: AnySpec;
}

interface Source {
  readonly path: string;
  readonly text: string;
}

/** One file as the targets in it are followed: what its names stand for, and where they come from. */
interface Unit {
  readonly imported: ReadonlyMap<string, string>;
  /** What `iii-effect`'s `observe` is called by here: `observe`, or `iii.observe` of the whole module. */
  readonly observes: ReadonlySet<string>;
  readonly path: string;
  readonly program: Node;
  readonly values: ReadonlyMap<string, Node>;
}

const unitOf = ({ path, text }: Source): Unit[] => {
  const file = parseFile(path, text);
  // A file that does not parse is a finding of the checks that need all of it.
  if (file instanceof UnparsedError) {
    return [];
  }
  const imported = new Map<string, string>();
  const observes = new Set<string>();
  const values = new Map<string, Node>();
  for (const node of nodesWithin(file.program)) {
    if (node.type === "ImportDeclaration") {
      for (const one of node.specifiers) {
        if (
          one.type === "ImportNamespaceSpecifier" &&
          node.source.value === "iii-effect"
        ) {
          observes.add(`${one.local.name}.observe`);
        }
        if (one.type === "ImportSpecifier") {
          const name = stringOf(one.imported) ?? nameOf(one.imported) ?? "";
          imported.set(one.local.name, name);
          if (name === "observe" && node.source.value === "iii-effect") {
            observes.add(one.local.name);
          }
        }
      }
    }
    if (
      node.type === "VariableDeclarator" &&
      node.id.type === "Identifier" &&
      node.init
    ) {
      values.set(node.id.name, node.init);
      // `const worker = yield* IIIWorker;`: the service observes too.
      if (
        node.init.type === "YieldExpression" &&
        nameOf(node.init.argument) === "IIIWorker"
      ) {
        observes.add(`${node.id.name}.observe`);
      }
    }
  }
  return [{ imported, observes, path, program: file.program, values }];
};

/** The value of one property of an object literal. */
const propertyOf = (object: ObjectExpression, name: string) =>
  object.properties
    .flatMap((one) => (one.type === "ObjectProperty" ? [one] : []))
    .find(({ key }) => (nameOf(key) ?? stringOf(key)) === name)?.value;

const isTrue = (object: ObjectExpression, name: string) => {
  const value = propertyOf(object, name);
  return value?.type === "BooleanLiteral" && value.value;
};

/** What makes a contract no target: it refuses the engine's fields, or the engine refuses it. */
type Wrong = "closed" | "private";

/** A contract that a target stands for: what is wrong with it, and its id where that is written. */
interface Found {
  readonly id: string | undefined;
  readonly wrong: Wrong | undefined;
}

/** What is wrong with the contract that `defineFunction({ … })` makes. */
const wrongIn = (object: ObjectExpression): Wrong | undefined => {
  if (isTrue(object, "private")) {
    return "private";
  }
  return propertyOf(object, "takesMore") !== undefined ||
    isTrue(object, "readOnly")
    ? undefined
    : "closed";
};

const wrongWith = (spec: AnySpec): Wrong | undefined => {
  if (spec.private) {
    return "private";
  }
  return isClosed(spec) ? "closed" : undefined;
};

const known = (spec: AnySpec | undefined): readonly Found[] =>
  spec === undefined ? [] : [{ id: spec.id, wrong: wrongWith(spec) }];

/** The contracts a piece of source makes. */
const written = (node: Node): readonly Found[] =>
  callsWithin(node).flatMap(({ args: [object], callee }) =>
    callee === "defineFunction" && object?.type === "ObjectExpression"
      ? [
          {
            id: stringOf(propertyOf(object, "id")),
            wrong: wrongIn(object),
          },
        ]
      : []
  );

/** The list a loop goes through and the property it calls `name`: `for (const { page } of PAGES)`. */
const loopOver = (unit: Unit, name: string) =>
  nodesWithin(unit.program)
    .flatMap((node) => {
      if (
        node.type !== "ForOfStatement" ||
        node.left.type !== "VariableDeclaration"
      ) {
        return [];
      }
      const pattern = node.left.declarations[0]?.id;
      const properties =
        pattern?.type === "ObjectPattern" ? pattern.properties : [];
      return properties.flatMap((one) =>
        one.type === "ObjectProperty" && nameOf(one.value) === name
          ? [{ key: nameOf(one.key) ?? name, list: node.right }]
          : []
      );
    })
    .at(0);

/**
 * Follows a target to the contracts it stands for; none where that cannot be told. A name is looked for
 * where it is used, then in the file it comes from, then among the contracts the worker exports. Names
 * are read as they are written, not by their scope.
 */
const follower = (contracts: readonly Contract[], units: readonly Unit[]) => {
  const exported = new Map(contracts.map((one) => [one.exported, one.spec]));
  /** What a name stands for in a file: its value there, or where it is imported from. */
  const valueOf = (name: string, unit: Unit) => {
    const own = unit.values.get(name);
    if (own !== undefined) {
      return { node: own, unit };
    }
    const from = unit.imported.get(name);
    const other = units.find(
      (one) => one !== unit && from !== undefined && one.values.has(from)
    );
    const node = from === undefined ? undefined : other?.values.get(from);
    return other === undefined || node === undefined
      ? undefined
      : { node, unit: other };
  };

  const inLoop = (
    name: string,
    unit: Unit,
    seen: ReadonlySet<string>
  ): readonly Found[] => {
    const loop = loopOver(unit, name);
    const list =
      loop === undefined ? undefined : valueOf(nameOf(loop.list) ?? "", unit);
    const items = list === undefined ? undefined : bare(list.node);
    return loop === undefined ||
      list === undefined ||
      items?.type !== "ArrayExpression"
      ? []
      : items.elements.flatMap((one) =>
          one?.type === "ObjectExpression"
            ? follow(propertyOf(one, loop.key), list.unit, seen)
            : []
        );
  };

  const byName = (
    name: string,
    unit: Unit,
    before: ReadonlySet<string>
  ): readonly Found[] => {
    // Two names that stand for each other, in two scopes, lead nowhere.
    const here = `${unit.path} ${name}`;
    if (before.has(here)) {
      return [];
    }
    const seen = new Set([...before, here]);
    const looped = inLoop(name, unit, seen);
    if (looped.length > 0) {
      return looped;
    }
    const value = valueOf(name, unit);
    const found =
      value === undefined ? [] : follow(value.node, value.unit, seen);
    return found.length > 0
      ? found
      : known(exported.get(unit.imported.get(name) ?? name));
  };

  const follow = (
    target: Node | null | undefined,
    unit: Unit,
    seen: ReadonlySet<string> = new Set()
  ): readonly Found[] => {
    const node = target ? bare(target) : undefined;
    if (node === undefined) {
      return [];
    }
    if (node.type === "Identifier") {
      return byName(node.name, unit, seen);
    }
    // `target.id`, the id of a contract.
    if (node.type === "MemberExpression" && nameOf(node.property) === "id") {
      return follow(node.object, unit, seen);
    }
    const id = stringOf(node);
    if (id !== undefined) {
      return known(contracts.find(({ spec }) => spec.id === id)?.spec);
    }
    const here = written(node);
    if (here.length > 0 || node.type !== "CallExpression") {
      return here;
    }
    // `onLog(…)`: the contract a function of the worker's makes.
    const maker = valueOf(nameOf(node.callee) ?? "", unit);
    return maker === undefined ? [] : written(maker.node);
  };
  return follow;
};

/** What to say of a target, by what is wrong with it. */
const WRONG = {
  closed:
    'refuses a field it does not take, and the engine adds its own (observer_id, function_id, …) to every delivery, so each would fail. Fix: takesMore: "The engine adds its own fields to what an observer gets." in its contract, or readOnly: true when it changes nothing',
  private:
    "is private, and the engine refuses a private function as an observer's target (docs/upstream.md), so the observer would never start. Fix: internal: true in place of private, and takesMore or readOnly: true",
} as const;

/** The targets of a worker's observers that refuse what the engine adds, and those nobody can tell of. */
const targetProblems = (
  contracts: readonly Contract[],
  sources: readonly Source[]
) => {
  const units = sources.flatMap(unitOf);
  const follow = follower(contracts, units);
  return units.flatMap((unit) =>
    callsWithin(unit.program)
      .filter(({ path }) => unit.observes.has(path.join(".")))
      .flatMap(({ args: [, target], line }) => {
        const where = `${unit.path}:${line}`;
        const found = follow(target, unit);
        return found.length === 0
          ? [
              `${where}: the target of observe(…) cannot be followed to its contract, so nothing tells whether it takes the fields the engine adds. Fix: give observe the contract by its name, or a name set to defineFunction(…) in the worker's source`,
            ]
          : found.flatMap(({ id, wrong }) =>
              wrong === undefined
                ? []
                : [
                    `${where}: the target of observe(…)${id === undefined ? "" : `, ${id},`} ${WRONG[wrong]}`,
                  ]
            );
      })
  );
};

/** Why a contract could not be served, or would refuse a caller of iii's own that may send more. */
const contractProblems = ({ spec }: Contract): string[] => {
  if (isClosed(spec) && isCalledByStock(spec.id)) {
    return [
      `${spec.id} is called by a worker of iii's own, and refuses a field it does not take: a new version of that worker may send more, and every call would fail. Fix: takesMore: "<which worker of iii's calls it>, and a new one may send more." in its contract`,
    ];
  }
  try {
    strayOf(spec);
    return [];
  } catch (error) {
    return [
      `${String(error)}. Fix: write the input so that every field of a call has one place, or say takesMore: "<who sends more than it takes, and why>" in its contract`,
    ];
  }
};

/** The functions of one worker that would refuse what they are sent, or could not be served. */
export const strayFieldProblems = (
  contracts: readonly Contract[],
  sources: readonly Source[]
): string[] => [
  ...new Set([
    ...targetProblems(contracts, sources),
    ...contracts.flatMap(contractProblems),
  ]),
];

export const OPEN_FILE = "scripts/takes-more.json";

/** One contract that says `takesMore`: its file, its id as written there, and why. */
const ListedEntry = Schema.Struct({
  file: Schema.String,
  id: Schema.String,
  why: Schema.String.check(Schema.isNonEmpty()),
});
type Listed = typeof ListedEntry.Type;

/** The list as the file holds it; none when it is no such list. */
export const readListed = (json: string) =>
  Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(ListedEntry)), {
    onExcessProperty: "error",
  })(json);

/** The contracts in a file that say `takesMore`, each as an entry of the list. */
const openIn = ({ path, text }: Source): Listed[] => {
  const file = parseFile(path, text);
  const asWritten = (node: Node) =>
    stringOf(node) ?? text.slice(node.start ?? 0, node.end ?? 0);
  return file instanceof UnparsedError
    ? []
    : callsWithin(file.program).flatMap(({ args: [object], callee }) => {
        const why =
          callee === "defineFunction" && object?.type === "ObjectExpression"
            ? propertyOf(object, "takesMore")
            : undefined;
        const id =
          object?.type === "ObjectExpression"
            ? propertyOf(object, "id")
            : undefined;
        return why === undefined
          ? []
          : [
              {
                file: path,
                id: id === undefined ? "id" : asWritten(id),
                why: asWritten(why),
              },
            ];
      });
};

/** Where the list and the contracts of the repository's source say different things. */
export const listedProblems = (
  listed: readonly Listed[],
  sources: readonly Source[]
): string[] => {
  const keyOf = (one: Listed) => JSON.stringify(one);
  const open = sources.flatMap(openIn);
  const inList = new Set(listed.map(keyOf));
  const inSource = new Set(open.map(keyOf));
  return [
    ...open.flatMap((one) =>
      inList.has(keyOf(one))
        ? []
        : [
            `${one.file}: ${one.id} says takesMore, so a mistyped field of a call is left out without a word, and ${OPEN_FILE} does not list it so. Fix: close it where nobody but people and agents calls it, or list it: ${keyOf(one)}`,
          ]
    ),
    ...listed.flatMap((one) =>
      inSource.has(keyOf(one))
        ? []
        : [
            `${OPEN_FILE} lists ${one.id} in ${one.file}, which does not say so there. Fix: take it off the list, or list what its contract says now`,
          ]
    ),
  ];
};
