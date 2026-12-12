/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a run is made of: where a step acts, what it reads, the steps themselves, and whether
// the run reads or writes. Declarative on purpose, so the boundary can be checked.
import { Schema } from "effect";

export const Path = Schema.String.check(
  Schema.isPattern(/^\/[^\s#]*$/u)
).annotate({
  description: "A path on the site's first origin, starting with /",
});
export const Method = Schema.Literals([
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
]);

/** Where on the page a step acts: a CSS selector, or the visible text of a control or link. */
export const Target = Schema.Union([
  Schema.Struct({ css: Schema.NonEmptyString }),
  Schema.Struct({ text: Schema.NonEmptyString }),
]).annotate({
  description:
    "A CSS selector ({css}) or the visible text of a button, link or label ({text}). The first visible match is used.",
});
export type Target = typeof Target.Type;

/** One value read off the page. */
export const Field = Schema.Struct({
  attr: Schema.optionalKey(
    Schema.NonEmptyString.annotate({
      description: "An attribute to read instead of the text, such as href",
    })
  ),
  css: Schema.NonEmptyString.annotate({
    description:
      "Where the value is, relative to the item when `each` is given",
  }),
});
export type Field = typeof Field.Type;

const Name = Schema.String.check(
  Schema.isPattern(/^[A-Za-z][A-Za-z0-9_]{0,62}$/u)
).annotate({ description: "The key the step's result is returned under" });
const Timeout = Schema.Int.check(
  Schema.isBetween({ maximum: 60_000, minimum: 100 })
);

/**
 * One step, as a person would take it. Declarative on purpose: a step cannot read cookies,
 * storage or anything the site did not show, and every address it reaches is checked against
 * the site's declared paths.
 */
/** What a read or a preview takes: a name, where to read and which fields. */
const Reading = {
  as: Name,
  each: Schema.optionalKey(
    Schema.NonEmptyString.annotate({
      description:
        "A CSS selector for repeated items: the result is a list, one record per item",
    })
  ),
  fields: Schema.Record(Schema.String, Field),
};

export const Step = Schema.Union([
  Schema.Struct({ do: Schema.Literal("go"), path: Path }),
  Schema.Struct({ do: Schema.Literal("click"), target: Target }),
  Schema.Struct({
    do: Schema.Literal("fill"),
    target: Target,
    value: Schema.String,
  }),
  Schema.Struct({
    do: Schema.Literal("choose"),
    option: Schema.String.annotate({
      description: "The option's value or label",
    }),
    target: Target,
  }),
  Schema.Struct({
    do: Schema.Literal("press"),
    key: Schema.Literals(["Enter", "Tab", "Escape", "ArrowDown", "ArrowUp"]),
  }),
  Schema.Struct({
    do: Schema.Literal("wait"),
    gone: Schema.optionalKey(
      Schema.Boolean.annotate({ description: "Wait until it is gone instead" })
    ),
    target: Target,
    timeout_ms: Schema.optionalKey(Timeout),
  }),
  Schema.Struct({ ...Reading, do: Schema.Literal("read") }),
  Schema.Struct({ ...Reading, do: Schema.Literal("preview") }).annotate({
    description:
      "Reads what the person is to approve, as read does, and returns its digest in `previews`. In a write run with no approval for it the run stops here; with one (intent.approved) it goes on only if the page shows exactly what was approved, else NotAsAgreed",
  }),
  Schema.Struct({
    css: Schema.NonEmptyString.annotate({ description: "Where the text is" }),
    do: Schema.Literal("expect"),
    equals: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "The whole text, not a part of it",
      })
    ),
    text: Schema.NonEmptyString.annotate({
      description:
        "What the page must say there before the run goes on, such as the price the person agreed to; case and spacing aside",
    }),
  }).annotate({
    description:
      "Stops the run with NotAsAgreed when the page says something else: put it before the step that commits",
  }),
  Schema.Struct({
    as: Name,
    body: Schema.optionalKey(Schema.Json),
    do: Schema.Literal("json"),
    method: Method,
    path: Path,
  }),
]).annotate({
  description:
    "go to a path, click, fill, choose, press, wait for something, read fields off the page, or call one of the site's own JSON endpoints from the page",
});
export type Step = typeof Step.Type;

/**
 * Whether a step acts on the site rather than looking at it: a click, a key press, typing,
 * picking an option, or a call that is not a GET. A run's effect is read from its steps, never
 * from what the caller says it is.
 */
export const acts = (step: Step): boolean =>
  step.do === "click" ||
  step.do === "press" ||
  step.do === "fill" ||
  step.do === "choose" ||
  (step.do === "json" && step.method !== "GET");

/** A preview's digest, as a run returned it. */
const Digest = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u));

/** Whether a run only reads, or changes something in the person's name, and what. */
export const Intent = Schema.Union([
  Schema.Literal("read"),
  Schema.Struct({
    approved: Schema.optionalKey(
      Schema.Record(Schema.String, Digest).annotate({
        description:
          "The digest of each preview, by its `as`, as an earlier run of the same steps returned it in `previews`. It proves only that the page still shows what the digest was made from, not that a person approved it: the calling service worker passes it only after a person's recorded allow for exactly the preview's words, used once",
      })
    ),
    write: Schema.NonEmptyString.annotate({
      description:
        "Exactly what will happen, as a person would confirm it: 'Order 3 items for USD 42.10, delivery Friday'",
    }),
  }),
]);
export type Intent = typeof Intent.Type;
