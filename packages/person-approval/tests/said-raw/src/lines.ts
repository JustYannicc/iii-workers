// What a worker's source could export, for said-raw.test.ts: a line that writes its values out, one that
// quotes by hand, one with a bare value, and one whose calls need an example.
import { Schema } from "effect";
import { defineFunction } from "iii-effect";

import { describeContract, implementDescription } from "../../../src/index.ts";
import { quotedName, quotedText } from "../../../src/line.ts";

const naming = (id: string, input = Schema.Struct({ name: Schema.String })) =>
  describeContract(
    defineFunction({
      description: "Names a thing.",
      id,
      input,
      output: Schema.Struct({}),
      readOnly: true,
    })
  );

export const good = implementDescription(
  naming("shop::good"),
  ({ name }) => `Name it ${quotedName(name)}`
);
/** Listed as a worker lists what it serves. */
export const others = [
  implementDescription(
    naming("shop::by-hand"),
    ({ name }) => `Name it "${name}"`
  ),
];
export const picky = implementDescription(
  naming(
    "shop::picky",
    Schema.Struct({ name: Schema.String }).check(
      Schema.makeFilter(({ name }) => name.startsWith("shop "))
    )
  ),
  ({ name }) => `Name it ${quotedName(name)}`
);

const Which = Schema.Union([
  Schema.Struct({ id: Schema.String }),
  Schema.Struct({ mail: Schema.String }),
]);
/** The second form a field can have, the second word of several, and the keys of a record. */
export const forms = implementDescription(
  describeContract(
    defineFunction({
      description: "Takes one of several.",
      id: "shop::forms",
      input: Schema.Struct({
        kind: Schema.Literals(["a", "b"]),
        labels: Schema.Record(Schema.String, Schema.String),
        size: Schema.String,
        which: Which,
      }),
      output: Schema.Struct({}),
      readOnly: true,
    })
  ),
  ({ kind, labels, size, which }) =>
    [
      `Take ${"id" in which ? quotedName(which.id) : which.mail}`,
      kind === "a" ? "" : `size ${size}`,
      ...Object.keys(labels),
    ].join(", ")
);
/** A name said as a text is. */
export const loose = implementDescription(
  naming("shop::loose"),
  ({ name }) => `Name it ${quotedText(name)}`
);
/** A text only some calls can have. */
export const rare = implementDescription(
  describeContract(
    defineFunction({
      description: "Has a note that needs an address beside it.",
      id: "shop::rare",
      input: Schema.Struct({
        note: Schema.optionalKey(Schema.String),
        to: Schema.String,
      }).check(
        Schema.makeFilter(
          ({ note, to }) => note === undefined || to.startsWith("shop@")
        )
      ),
      output: Schema.Struct({}),
      readOnly: true,
    })
  ),
  ({ note = "", to }) => `Tell ${quotedName(to)} ${quotedName(note)}`
);
