// Whether a path such as `task.labels.0` exists in what a function says it answers. A schema that
// says nothing about a place lets anything through: only what it rules out is a problem.
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const Node = Schema.Struct({
  $ref: Schema.optionalKey(Schema.String),
  additionalProperties: Schema.optionalKey(Schema.Json),
  allOf: Schema.optionalKey(Schema.Array(Schema.Json)),
  anyOf: Schema.optionalKey(Schema.Array(Schema.Json)),
  items: Schema.optionalKey(Schema.Json),
  oneOf: Schema.optionalKey(Schema.Array(Schema.Json)),
  patternProperties: Schema.optionalKey(Schema.Json),
  properties: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  type: Schema.optionalKey(Schema.Json),
});
const readNode = Schema.decodeUnknownOption(Node);

/** A place in a schema: the schema whole, for its references, and the part that is meant. */
export interface Place {
  readonly root: Schema.Json;
  readonly node: Schema.Json;
}

export type Found =
  | { readonly kind: "there"; readonly place: Place }
  /** The schema does not say. */
  | { readonly kind: "unknown" }
  | {
      readonly kind: "missing";
      readonly name: string;
      readonly has: readonly string[];
    };

export const placeOf = (root: Schema.Json): Place => ({ node: root, root });

const referred = (root: Schema.Json, ref: string): Schema.Json | undefined => {
  let node: Schema.Json | undefined = ref.startsWith("#/") ? root : undefined;
  for (const key of ref.slice(2).split("/")) {
    const inside = Schema.decodeUnknownOption(
      Schema.Record(Schema.String, Schema.Json)
    )(node);
    node = Option.isSome(inside) ? inside.value[key] : undefined;
  }
  return node;
};

/** How far references are followed, so one that names itself ends. */
const DEEPEST = 12;

/** Whether a node says something of its own, beside the ways it can be. */
const saysMore = (node: typeof Node.Type): boolean =>
  node.properties !== undefined ||
  node.items !== undefined ||
  node.patternProperties !== undefined ||
  node.additionalProperties !== undefined;

/** The places a node may stand for: itself, and each way it can be, `null` aside. */
const ways = (place: Place, depth = 0): readonly (typeof Node.Type)[] => {
  const node = Option.getOrUndefined(readNode(place.node));
  if (node === undefined || depth > DEEPEST) {
    return [];
  }
  const next =
    node.$ref === undefined
      ? [...(node.anyOf ?? []), ...(node.oneOf ?? []), ...(node.allOf ?? [])]
      : [referred(place.root, node.$ref) ?? {}];
  const inner = next.flatMap((way) =>
    ways({ node: way, root: place.root }, depth + 1)
  );
  return next.length === 0 || saysMore(node) ? [node, ...inner] : inner;
};

/** A place that may be any of these; each once, or a schema that names itself doubles at every step. */
const oneOf = (nodes: readonly Schema.Json[], root: Schema.Json): Place => {
  const each = new Map(nodes.map((node) => [JSON.stringify(node), node]));
  const [first = {}, ...more] = each.values();
  return {
    node: more.length === 0 ? first : { anyOf: [first, ...more] },
    root,
  };
};

const step = (place: Place, key: string): Found => {
  const nodes = ways(place).filter((node) => node.type !== "null");
  const has = new Set<string>();
  /** What it is in each way the place can be that has it. */
  const found: Schema.Json[] = [];
  let silent = nodes.length === 0;
  for (const node of nodes) {
    const names = Object.keys(node.properties ?? {});
    const inner = names.includes(key) ? node.properties?.[key] : undefined;
    if (inner !== undefined) {
      found.push(inner);
    }
    if (node.items !== undefined && /^\d+$/u.test(key)) {
      found.push(node.items);
    }
    // Named fields and others beside them: what those are is not said.
    const isOpen =
      node.patternProperties !== undefined ||
      (node.additionalProperties !== undefined &&
        node.additionalProperties !== false);
    silent ||= isOpen || (names.length === 0 && node.items === undefined);
    for (const name of names) {
      has.add(name);
    }
  }
  if (found.length > 0) {
    // Where one way does not say, whatever is inside may be there.
    return {
      kind: "there",
      place: oneOf(silent ? [...found, {}] : found, place.root),
    };
  }
  return silent
    ? { kind: "unknown" }
    : { has: [...has], kind: "missing", name: key };
};

/** Where `keys` lead from `place`. */
export const follow = (place: Place, keys: readonly string[]): Found => {
  let found: Found = { kind: "there", place };
  for (const key of keys) {
    if (found.kind !== "there") {
      return found;
    }
    found = step(found.place, key);
  }
  return found;
};

/** What each item of a list is, or none when the schema does not say. */
export const itemOf = (place: Place): Place | undefined => {
  const items = ways(place).flatMap((node) =>
    node.items === undefined ? [] : [node.items]
  );
  return items.length === 0 ? undefined : oneOf(items, place.root);
};
