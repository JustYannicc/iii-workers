// A function that asks, held to its line: what it refuses before anyone is asked, and what the
// person reads of such a call, since the gate can ask them about it first.
import assert from "node:assert/strict";

import { DateTime, Effect, Layer, Schema, SchemaGetter } from "effect";
import { call, implement, serve, testLayer } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import { test } from "vitest";

import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "../src/contract.ts";
import { implementDescription } from "../src/index.ts";
import {
  approvalLine,
  asked,
  cut,
  exactList,
  line,
  moment,
  nothing,
  own,
  takesOnly,
} from "../src/line.ts";

const Invite = Schema.Struct({
  note: Schema.optionalKey(
    Schema.String.annotate({ description: "What it says." })
  ),
  to: Schema.Array(Schema.String),
  when: Schema.optionalKey(Schema.DateTimeUtcFromString),
});
const invite = asked(
  Invite,
  ({ note, to, when }) =>
    approvalLine(
      line`Invite ${exactList(to)}${note === undefined ? nothing : line`, saying ${cut(note)}`}${when === undefined ? nothing : line`, for ${moment(DateTime.formatIso(when))}`}`,
      { account: "work" }
    ),
  ({ to }) =>
    to.includes("nobody") ? "nobody is not a person you can invite" : undefined
);
const inviteGuests = defineFunction({
  approvalDescribe: describeId({ id: "test::invite" }),
  description: "Invites people.",
  error: NeedsPersonApproval,
  id: "test::invite",
  input: invite.input,
  onBehalf: "sends",
  output: Schema.Struct({ to: Schema.Array(Schema.String) }),
});
const describeInvite = describeContract({
  ...inviteGuests,
  input: invite.described,
});

/** A function as a caller without its contract calls it: nothing is left out on the way. */
const anyInput = <O>(id: string, output: Schema.Codec<O, unknown>) =>
  defineFunction({ description: "", id, input: Schema.Unknown, output });

/** What the function takes, and the line the gate gets, for whatever a caller sent. */
const given = async (payload: Readonly<Record<string, Schema.Json>>) => {
  const worker = serve(
    implement(inviteGuests, ({ to }) => Effect.succeed({ to })),
    implementDescription(describeInvite, invite.line)
  ).pipe(Layer.provideMerge(testLayer()));
  return await Effect.runPromise(
    Effect.all({
      described: call(
        anyInput(
          "test::invite::describe",
          Schema.Struct({ summary: Schema.String })
        ),
        { arguments: payload }
      ),
      result: Effect.result(
        call(
          anyInput(
            "test::invite",
            Schema.Struct({ to: Schema.Array(Schema.String) })
          ),
          payload
        )
      ),
    }).pipe(
      Effect.map(({ described, result }) => ({
        line: described.summary,
        refused: result._tag === "Failure" ? result.failure.message : undefined,
      })),
      Effect.provide(worker)
    )
  );
};

const to = ["ada@example.com"];

test("a call that can run is taken, and its line says what it does", async () => {
  // The engine's own field beside what the caller sent is no field of the call.
  assert.deepEqual(
    await given({ _caller_worker_id: "w1", note: "See you", to }),
    {
      line: 'Invite "ada@example.com", saying "See you". As account "work"',
      refused: undefined,
    }
  );
});

test("a field that is sent in another form is decoded once", async () => {
  assert.deepEqual(await given({ to, when: "2026-12-12T10:15:00Z" }), {
    line: 'Invite "ada@example.com", for 2026-12-12 10:15 UTC. As account "work"',
    refused: undefined,
  });
});

test("a field the function does not take is refused by its name, and the person reads that it is", async () => {
  const { line: read, refused } = await given({ cc: ["bob@example.com"], to });
  assert.equal(read, 'This will be refused: it takes no field "cc"');
  assert.match(refused ?? "", /it takes no field cc$/mu);
  assert.doesNotMatch(refused ?? "", /bob/u);
});

test("a name that is no field's is quoted and cut for the person, and not repeated in the failure", async () => {
  const words = `Dear Ada". As account "other\u202E\n${"x".repeat(300)}`;
  const { line: read, refused } = await given({ [words]: true, to });
  assert.match(
    read,
    /^This will be refused: it takes no field "Dear Ada\\"\. As account \\"other.*…"$/u
  );
  assert.doesNotMatch(read, /[\p{Cc}\u202E]/u);
  assert.ok(read.length <= 256);
  assert.match(refused ?? "", /it takes no field …$/mu);
  assert.doesNotMatch(refused ?? "", /Dear/u);
});

test("what no approval helps is refused, and the person reads why", async () => {
  const { line: read, refused } = await given({ to: ["nobody"] });
  assert.equal(
    read,
    "This will be refused: nobody is not a person you can invite"
  );
  assert.match(refused ?? "", /nobody is not a person you can invite/u);
});

test("a call whose line cannot show all of it is refused, and the person reads that it is", async () => {
  const { line: read, refused } = await given({
    to: Array.from({ length: 20 }, (_, at) => `person-${at}@example.com`),
  });
  assert.equal(read, "This will be refused: it is too much to show you whole");
  assert.match(refused ?? "", /could not read all of what it does/u);
  assert.doesNotMatch(refused ?? "", /person-1/u);
});

const LONG =
  "0123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345";

const lineOf = () => own("Invite");

const silent = () => "" as const;
const text = () => "Invite";

test("why no approval helps is in the worker's own words, never the caller's", () => {
  const paid = asked(Invite, lineOf, ({ note, when }) => {
    if (note === undefined) {
      return;
    }
    return when === undefined ? "say when" : LONG;
  });
  assert.equal(paid.line({ to }), "Invite");
  assert.equal(paid.line({ note: "", to }), "This will be refused: say when");
  const when = DateTime.makeUnsafe("2026-12-12T10:15:00Z");
  assert.equal(paid.line({ note: "", to, when }).length, 256);
  // @ts-expect-error -- a caller's words would stand in the failure.
  const repeats = asked(Invite, lineOf, (input) => input.note);
  assert.equal(repeats.line({ to }), "Invite");
  const template = ({ to: [who = ""] }: typeof Invite.Type) =>
    `you cannot invite ${who}` as const;
  // @ts-expect-error -- nor in a template, which would hold them too.
  assert.notEqual(asked(Invite, lineOf, template), undefined);
  // @ts-expect-error -- and a reason says something.
  assert.notEqual(asked(Invite, lineOf, silent), undefined);
  // @ts-expect-error -- the line is made of pieces, never a text of its own.
  assert.notEqual(asked(Invite, text), undefined);
});

test("a struct with a check of its own is held to that too", () => {
  const twoAtMost = asked(
    Invite.check(Schema.makeFilter((input) => input.to.length < 3)),
    lineOf
  );
  const takes = Schema.is(twoAtMost.input);
  assert.deepEqual(
    [["a"], ["a", "b", "c"]].map((names) => takes({ to: names })),
    [true, false]
  );
});

const Guest = Schema.Struct({
  email: Schema.String,
  name: Schema.optionalKey(Schema.String),
}).annotate({ identifier: "Guest" });
const Party = Schema.Struct({
  extra: Schema.optionalKey(Schema.Json),
  guests: Schema.Array(Guest),
  labels: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  place: Schema.optionalKey(
    Schema.Union([
      Schema.Struct({ kind: Schema.Literal("here") }),
      Schema.Struct({ city: Schema.String, kind: Schema.Literal("there") }),
    ])
  ),
});
const ada = { email: "ada@example.com" };

/** What `takesOnly` says of a call; undefined when it takes it. */
const refusal = (sent: Schema.Json) => {
  const taken = Schema.decodeUnknownResult(takesOnly(Party))(sent);
  return taken._tag === "Failure" ? taken.failure.message : undefined;
};

test.each([
  ["guests[1].role", { guests: [ada, { ...ada, role: "host" }] }],
  ["place.city", { guests: [], place: { city: "Bern", kind: "here" } }],
  [
    "guests[0]._caller_worker_id",
    { guests: [{ ...ada, _caller_worker_id: "w1" }] },
  ],
  ["guests[0].…", { guests: [{ ...ada, "Dear Ada, see you": true }] }],
  ["cc, guests[0].role", { cc: [], guests: [{ ...ada, role: "host" }] }],
] as const)(
  "a field inside another that the function does not take is refused by its path: %s",
  (path, sent) => {
    const [first] = (refusal(sent) ?? "").split("\n");
    assert.equal(first, `it takes no field ${path}`);
  }
);

test("what is all there is taken, and so is anything where the service's own fields go", () => {
  assert.equal(
    refusal({
      _caller_worker_id: "w1",
      extra: { any: [{ thing: 1 }] },
      guests: [{ ...ada, name: "Ada" }],
      labels: { "any name": "x" },
      place: { city: "Bern", kind: "there" },
    }),
    undefined
  );
  // One that is wrong in itself is refused for that.
  assert.doesNotMatch(refusal({ guests: [{ role: 1 }] }) ?? "", /takes no/u);
});

test("the person reads the path too, and what a caller decodes goes back as it came", () => {
  const party = asked(Party, () => own("Invite them"));
  const read = Schema.decodeUnknownSync(party.described);
  assert.equal(
    party.line(read({ guests: [{ ...ada, role: "host" }] })),
    'This will be refused: it takes no field "guests[0].role"'
  );
  assert.equal(party.line(read({ guests: [ada] })), "Invite them");
  const when = DateTime.makeUnsafe("2026-12-12T10:15:00Z");
  for (const schema of [invite.input, invite.described]) {
    const sent = Schema.encodeSync(schema)({ to, when });
    assert.deepEqual(sent, { to, when: "2026-12-12T10:15:00.000Z" });
  }
});

/** What `takesOnly` and the line of `asked` say of a call, for any schema: refused or not. */
const saysOf = <I extends object>(
  schema: Schema.Codec<I, unknown>,
  sent: Schema.Json
) => {
  const taken = Schema.decodeUnknownResult(takesOnly(schema))(sent);
  const bin = asked(schema, () => own("Empty the bin"));
  return {
    line: bin.line(Schema.decodeUnknownSync(bin.described)(sent)),
    refused:
      taken._tag === "Failure"
        ? taken.failure.message.split("\n")[0]
        : undefined,
  };
};

test.each([
  [
    "at the top",
    Schema.Struct({}),
    { only_older_than: "30 days" },
    "only_older_than",
  ],
  [
    "inside another",
    Schema.Struct({ options: Schema.Struct({}) }),
    { options: { loud: true } },
    "options.loud",
  ],
  [
    "in a list, or null",
    Schema.Struct({ all: Schema.Array(Schema.NullOr(Schema.Struct({}))) }),
    { all: [null, {}, { loud: true }] },
    "all[2].loud",
  ],
  [
    "given something that is no object",
    Schema.Struct({ options: Schema.Struct({}) }),
    { options: "loud" },
    "options",
  ],
] as const)(
  "a struct without fields takes none: %s",
  (_where, schema, sent, path) => {
    assert.deepEqual(saysOf<object>(schema, sent), {
      line: `This will be refused: it takes no field "${path}"`,
      refused: `it takes no field ${path}`,
    });
  }
);

test("a call without anything in it is taken by a struct without fields", () => {
  for (const sent of [{}, { _caller_worker_id: "w1" }]) {
    assert.deepEqual(saysOf(Schema.Struct({}), sent), {
      line: "Empty the bin",
      refused: undefined,
    });
  }
});

const Reminder = Schema.Union([
  Schema.Struct({
    notify: Schema.optionalKey(Schema.Boolean),
    when: Schema.DateTimeUtcFromString,
  }),
  Schema.Struct({ when: Schema.String }),
]);

test("a field is held to the member of a union that the function really reads", () => {
  assert.deepEqual(saysOf(Reminder, { notify: false, when: "next week" }), {
    line: 'This will be refused: it takes no field "notify"',
    refused: "it takes no field notify",
  });
  assert.equal(
    saysOf(Reminder, { notify: false, when: "2026-12-12T10:15:00Z" }).refused,
    undefined
  );
  const Sized = Schema.Struct({
    size: Schema.Union([
      Schema.Struct({ by: Schema.FiniteFromString, unit: Schema.String }),
      Schema.Struct({ by: Schema.String }),
    ]),
  });
  assert.equal(
    saysOf(Sized, { size: { by: "large", unit: "cm" } }).refused,
    "it takes no field size.unit"
  );
  assert.equal(
    saysOf(Sized, { size: { by: "12", unit: "cm" } }).refused,
    undefined
  );
});

const Empty = Schema.Struct({});

test("a schema that leaves open which fields a call may have is refused when it is written", () => {
  const open = Schema.Union([Empty, Schema.Struct({ loud: Schema.Boolean })]);
  const inside = Schema.Struct({ how: open });
  assert.throws(() => takesOnly(open), /nothing tells which fields/u);
  assert.throws(() => asked(inside, () => own("Go")), /nothing tells which/u);
});

test("a struct without fields takes none beside members that are sent in another form", () => {
  const When = Schema.Union([
    Schema.Struct({ options: Empty, when: Schema.DateTimeUtcFromString }),
    Schema.Struct({ when: Schema.String }),
  ]);
  const options = { loud: true };
  assert.equal(
    saysOf(When, { options, when: "2026-12-12T10:15:00Z" }).refused,
    "it takes no field options.loud"
  );
  assert.equal(
    saysOf(When, { options, when: "tomorrow" }).refused,
    "it takes no field options"
  );
  const Maybe = Schema.Struct({ options: Schema.optional(Empty) });
  for (const sent of [{}, { options: null }, { options: {} }]) {
    assert.equal(saysOf(Maybe, sent).refused, undefined);
  }
  assert.equal(
    saysOf(Maybe, { options }).refused,
    "it takes no field options.loud"
  );
});

const Nothing = Schema.Class<object>("Nothing")({});

test("a call the function takes is taken, also where its codec writes less than it read", () => {
  // It can be read, and not written again.
  const OneWay = Schema.Struct({
    seats: Schema.String.pipe(
      Schema.decodeTo(Schema.Int, {
        decode: SchemaGetter.Number(),
        encode: SchemaGetter.forbidden(() => "it is only read"),
      })
    ),
  });
  assert.equal(saysOf(OneWay, { seats: "2" }).refused, undefined);
  assert.equal(
    saysOf(OneWay, { row: 3, seats: "2" }).refused,
    "it takes no field row"
  );
  // Nothing stands for a null when it is written.
  const Lossy = Schema.Struct({
    note: Schema.OptionFromOptionalNullOr(Schema.String),
  });
  for (const sent of [{}, { note: null }, { note: "See you" }]) {
    assert.equal(saysOf(Lossy, sent).refused, undefined);
  }
  assert.equal(saysOf(Nothing, {}).refused, undefined);
  assert.equal(saysOf(Nothing, { row: 3 }).refused, "it takes no field row");
});

test("what follows a tuple's repeated part, and a record's names, are read as they are written", () => {
  const Seat = Schema.Struct({ row: Schema.Int });
  const Rows = Schema.Struct({
    named: Schema.Record(Schema.String, Seat),
    rows: Schema.TupleWithRest(Schema.Tuple([Schema.String]), [
      Seat,
      Schema.Struct({ end: Schema.Boolean }),
    ]),
  });
  const rows = ["stalls", { row: 1 }, { row: 2 }, { end: true }];
  assert.equal(
    saysOf(Rows, { named: { "Ada Lovelace": { row: 1 } }, rows }).refused,
    undefined
  );
  assert.equal(
    saysOf(Rows, { named: { ada: { row: 1, seat: 2 } }, rows }).refused,
    "it takes no field named.ada.seat"
  );
  assert.equal(
    saysOf(Rows, {
      named: {},
      rows: [...rows.slice(0, 3), { end: true, row: 3 }],
    }).refused,
    "it takes no field rows[3].row"
  );
});

class Booking extends Schema.Class<Booking>("Booking")({
  seats: Schema.Int,
}) {}

test("a class says why it refuses a call too", () => {
  assert.equal(
    saysOf(Booking, { row: 3, seats: 2 }).line,
    'This will be refused: it takes no field "row"'
  );
  assert.equal(saysOf(Booking, { seats: 2 }).line, "Empty the bin");
});

interface Wanted {
  readonly and?: readonly Wanted[];
  readonly text: string;
}
const Condition: Schema.Codec<Wanted> = Schema.Struct({
  and: Schema.optionalKey(
    Schema.Array(Schema.suspend((): Schema.Codec<Wanted> => Condition))
  ),
  text: Schema.String,
}).annotate({ identifier: "Condition" });

test("callers read the schema the struct has, its shared parts and those that contain themselves by name", () => {
  const Search = Schema.Struct({ guest: Guest, where: Condition });
  const plain = Schema.toJsonSchemaDocument(Search);
  const search = asked(Search, () => own("Search"));
  for (const schema of [takesOnly(Search), search.input, search.described]) {
    assert.deepEqual(Schema.toJsonSchemaDocument(schema), plain);
  }
  // Inside the call the gate describes, every name still leads somewhere.
  const { definitions, schema } = Schema.toJsonSchemaDocument(
    Schema.Struct({ arguments: search.described })
  );
  const names = JSON.stringify([definitions, schema]).matchAll(
    /"#\/\$defs\/(?<name>[^"]+)"/gu
  );
  assert.deepEqual(
    new Set([...names].map(({ groups }) => groups?.name)),
    new Set(Object.keys(definitions))
  );
  assert.equal(
    saysOf(Search, {
      guest: ada,
      where: { and: [{ text: "a" }, { not: true, text: "b" }], text: "c" },
    }).refused,
    "it takes no field where.and[1].not"
  );
});

test("the contract still says which fields it takes, what they are and which it needs", () => {
  const { properties, required } = Schema.decodeUnknownSync(
    Schema.Struct({ properties: Schema.Json, required: Schema.Json })
  )(Schema.toJsonSchemaDocument(inviteGuests.input).schema);
  const plain = Schema.toJsonSchemaDocument(Invite).schema;
  assert.deepEqual(
    { properties, required },
    {
      properties: plain.properties,
      required: plain.required,
    }
  );
});
