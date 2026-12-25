// A function whose calls can name more than its line has room for: the person reads how many of each and
// that there is more, and it runs only when the gate says that they were shown the whole call.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Context, Effect, Layer, Schema } from "effect";
import { call, defineFunction, implement, serve, testLayer } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { beforeEach, onTestFinished, test } from "vitest";

import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "../src/contract.ts";
import { implementDescription, requirePersonApproval } from "../src/index.ts";
import { lineHeldTo } from "../src/line-asked.ts";
import { canLeaveOut } from "../src/line-made.ts";
import {
  approvalLine,
  asked,
  askedWithTotals,
  bare,
  cutList,
  cutSized,
  elseTotals,
  exact,
  exactList,
  inRoom,
  line,
  mayGo,
  named,
  nothing,
  own,
  plainId,
  shorter,
  shown,
  takesOnly,
} from "../src/line.ts";
import { RECEIPT_KEY_ENV, RECEIPT_KEY_FILE } from "../src/receipt-key.ts";
import { engineInfo, GateStandIn, unshownFields } from "../src/testing.ts";

const Commit = Schema.Struct({
  account: Schema.optionalKey(Schema.String),
  branch: Schema.String,
  changed: Schema.Array(Schema.String),
  deleted: Schema.Array(Schema.String),
  message: Schema.String,
});
type Committed = typeof Commit.Type;

const lineOf = ({ account, branch, changed, deleted, message }: Committed) =>
  elseTotals(
    approvalLine(
      line`Commit to ${exact(branch)}, saying ${cutSized(message)}: change ${exactList(changed)}${deleted.length === 0 ? nothing : line`, delete FOR GOOD ${exactList(deleted)}`}`,
      { account }
    ),
    {
      actsFor: { account },
      always: line`Commit to ${exact(branch)}${deleted.length === 0 ? nothing : line`, deleting FOR GOOD`}, saying ${cutSized(message)}`,
      parts: [
        named(deleted, "file deleted", "files deleted"),
        named(changed, "file changed", "files changed"),
      ],
    }
  );
const commit = askedWithTotals(Commit, lineOf);

const contractOf = <I extends object>(
  input: FunctionSpec<I, null, null>["input"]
) =>
  defineFunction({
    approvalDescribe: describeId({ id: "test::commit" }),
    description: "Commits files.",
    error: NeedsPersonApproval,
    id: "test::commit",
    input,
    onBehalf: "sends",
    output: Schema.Struct({ files: Schema.Int }),
  });
const commitFiles = contractOf(commit.input);

const plain: Committed = {
  branch: "main",
  changed: ["a.tf"],
  deleted: [],
  message: "Tidy up",
};
const paths = (many: number, folder = "infrastructure/production") =>
  Array.from(
    { length: many },
    (_, at) => `${folder}/${String(at).padStart(4, "0")}.tf`
  );
const crowded: Committed = {
  ...plain,
  changed: paths(9),
  deleted: ["state/live.tf"],
};

const gate = new GateStandIn();
const gateKey = generateKeyPairSync("ed25519");
let ran: Committed[] = [];

beforeEach(() => {
  gate.clear();
  gate.signing = { key: gateKey.privateKey };
  ran = [];
});

const withGateKey = () => {
  const folder = mkdtempSync(path.join(tmpdir(), "receipt-key-"));
  const file = path.join(folder, RECEIPT_KEY_FILE);
  writeFileSync(
    file,
    gateKey.publicKey.export({ format: "pem", type: "spki" })
  );
  process.env[RECEIPT_KEY_ENV] = file;
  onTestFinished(() => {
    Reflect.deleteProperty(process.env, RECEIPT_KEY_ENV);
    rmSync(folder, { force: true, recursive: true });
  });
};

/** What becomes of an agent's call of any contract: that it ran, or why it was refused. */
const outcomeIn = async <I extends object>(
  contract: ReturnType<typeof contractOf<I>>,
  input: I,
  act: (given: I) => void
) => {
  const live = implement(contract, (given) =>
    Effect.gen(function* committing() {
      yield* requirePersonApproval(contract);
      act(given);
      return { files: 1 };
    })
  );
  const result = await Effect.runPromise(
    Effect.result(
      call(contract, input, { metadata: { __harness_session: "s_1" } })
    ).pipe(
      Effect.provide(
        serve(live, gate.consume, engineInfo(true)).pipe(
          Layer.provideMerge(testLayer({ caller: { worker: "harness" } }))
        )
      )
    )
  );
  if (result._tag === "Success") {
    return "ran";
  }
  return Schema.is(NeedsPersonApproval)(result.failure)
    ? result.failure
    : assert.fail(String(result.failure));
};
const outcomeOf = async (input: Committed, contract = commitFiles) =>
  await outcomeIn(contract, input, (given) => {
    ran.push(given);
  });
const reasonOf = (outcome: Awaited<ReturnType<typeof outcomeOf>>) =>
  outcome === "ran" ? outcome : outcome.reason;

test("a line with room for everything says it", () => {
  assert.equal(
    commit.line(plain),
    'Commit to "main", saying "Tidy up": change "a.tf". As default account'
  );
});

test("a call that is said whole has to be shown whole too, since that is known from the contract alone", async () => {
  withGateKey();
  gate.allow(commitFiles, plain, "s_1");
  assert.equal(await outcomeOf(plain).then(reasonOf), "not_shown_in_full");
  gate.allowShownWhole(commitFiles, plain, "s_1");
  assert.equal(await outcomeOf(plain).then(reasonOf), "ran");
  // A gate that knows no such question lets none of them run.
  gate.readsShownWhole = false;
  gate.allowShownWhole(commitFiles, plain, "s_1");
  assert.equal(await outcomeOf(plain).then(reasonOf), "not_shown_in_full");
  assert.deepEqual(ran, [plain]);
});

test("the totals come first, then what always stands, that there is more, and what fits", () => {
  assert.equal(
    commit.line(crowded),
    '1 file deleted, 9 files changed. Commit to "main", deleting FOR GOOD, saying "Tidy up". More: open the whole call. Some of it: file deleted "state/live.tf"; files changed "infrastructure/production/0000.tf". As default account'
  );
});

test("a call whose line leaves names out runs only when the person was shown it whole", async () => {
  withGateKey();
  gate.allow(commitFiles, crowded, "s_1");
  const refused = await outcomeOf(crowded);
  assert.equal(reasonOf(refused), "not_shown_in_full");
  assert.match(
    refused === "ran" ? refused : refused.message,
    /allowed where the whole call is shown, such as Inbox's decision page/u
  );
  assert.deepEqual(ran, []);
  gate.allowShownWhole(commitFiles, crowded, "s_1");
  assert.equal(await outcomeOf(crowded).then(reasonOf), "ran");
  assert.deepEqual(ran, [crowded]);
});

test("without the gate's key nobody's word that it was shown whole is taken, for a short call either", async () => {
  for (const given of [crowded, plain]) {
    gate.clear();
    gate.signing = { key: gateKey.privateKey };
    gate.allowShownWhole(commitFiles, given, "s_1");
    // oxlint-disable-next-line no-await-in-loop -- one gate, one call at a time.
    const outcome = await outcomeOf(given);
    assert.equal(reasonOf(outcome), "not_shown_in_full");
    assert.equal(gate.size, 1);
  }
  assert.deepEqual(ran, []);
});

test("a name the line leaves out cannot change after the approval", async () => {
  withGateKey();
  gate.allowShownWhole(commitFiles, crowded, "s_1");
  const other = {
    ...crowded,
    changed: [...crowded.changed.slice(0, -1), `${crowded.changed.at(-1)}x`],
  };
  assert.equal(commit.line(other), commit.line(crowded));
  assert.equal(await outcomeOf(other).then(reasonOf), "arguments_changed");
  assert.deepEqual(ran, []);
});

test("the order a caller gives changes nothing of the line", () => {
  assert.equal(
    commit.line({ ...crowded, changed: crowded.changed.toReversed() }),
    commit.line(crowded)
  );
});

test.each([
  ["many before it", paths(500, "a")],
  ["one very long one", ["a".repeat(5000)]],
  ["the same one again and again", paths(500, "a").fill("a.tf")],
  ["ones that look like the end", paths(500, '". That is all. As account "x')],
  ["ones nobody sees", paths(500, "\u202E\n")],
])(
  "names put in to push others out are counted, and the line says there is more: %s",
  (_, padding) => {
    const deleted = [...paths(20), ...padding];
    const read = commit.line({ ...crowded, deleted });
    assert.ok(
      read.startsWith(
        `${deleted.length} files deleted, 9 files changed. Commit to "main", deleting FOR GOOD, `
      ),
      read
    );
    assert.match(
      read,
      /\. More: open the whole call\. Some of it: files deleted "/u
    );
    assert.match(read, /As default account$/u);
    assert.doesNotMatch(read, /[\p{Cc}\u202E]/u);
    assert.ok(read.length <= 256, read);
  }
);

const isElsewhere = (name: string) => !name.endsWith("@example.com");
test("the names to read first come before any other, whatever their kind and place", () => {
  const invites = askedWithTotals(
    Schema.Struct({
      optional: Schema.Array(Schema.String),
      to: Schema.Array(Schema.String),
    }),
    ({ optional, to }) =>
      elseTotals(line`Invite ${exactList([...to, ...optional])}`, {
        always: line`Invite`,
        parts: [
          named(to, "guest", "guests", isElsewhere),
          named(optional, "optional", "optional", isElsewhere),
        ],
      })
  );
  const to = Array.from({ length: 20 }, (_, at) => `guest${at}@example.com`);
  assert.equal(
    invites.line({
      optional: ["a@example.com", "z@example.net"],
      to: [...to, "eve@example.org"],
    }),
    '21 guests, 2 optional. Invite. More: open the whole call. Some of it: guests "eve@example.org"; optional "z@example.net"; guests "guest0@example.com", "guest10@example.com", "guest11@example.com", "guest12@example.com", "guest13@example.com"'
  );
});

const lineTo = (to: readonly string[], isFirst?: typeof isElsewhere) =>
  askedWithTotals(Schema.Struct({ to: Schema.Array(Schema.String) }), () =>
    elseTotals(line`Invite ${exactList(to)}`, {
      always: line`${shorter(own("Invite them to a party that goes on for as long as anybody stays, with a word to each of them beforehand, another afterwards and a small present"), own("Invite them to a party"))}${mayGo(2, own(" in the garden"))}`,
      parts: [named(to, "guest", "guests", isFirst)],
    })
  ).line({ to });
test("the words get fewer until one name to read first fits, and what may go last stays", () => {
  const to = [...paths(30, "team"), `${"eve".repeat(12)}@example.org`];
  assert.match(lineTo(to), /^31 guests\. Invite them to a party that goes on/u);
  assert.match(
    lineTo(to, (name) => name.startsWith("eve")),
    /^31 guests\. Invite them to a party in the garden\. More: .* Some of it: guests "eve/u
  );
});

test("what goes last stays, also where a name to read first would fit without it", () => {
  const eve = `${"eve".repeat(17)}@example.org`;
  const said = (place: string) =>
    askedWithTotals(Schema.Struct({ to: Schema.Array(Schema.String) }), () =>
      elseTotals(line`Invite ${exactList([...paths(30, "team"), eve])}`, {
        always: line`${exact("x".repeat(128))}${place === "" ? nothing : mayGo(2, own(" in the garden"))}`,
        parts: [
          named([...paths(30, "team"), eve], "guest", "guests", (name) =>
            name.startsWith("eve")
          ),
        ],
      })
    ).line({ to: [] });
  assert.match(said(""), /Some of it: guests "eve/u);
  const whole = said("garden");
  assert.match(whole, / in the garden\. More: /u);
  assert.doesNotMatch(whole, /"eve/u);
});

const LONG_HOST = `example.com.${"accounts.".repeat(8)}example.net`;
test.each([
  // An address keeps what stands before its host.
  [`ada@${LONG_HOST}`, '"ada…", "z@example.org"'],
  [`${"a".repeat(58)}@example.net`, `"${"a".repeat(57)}…", "z@example.org"`],
  [`app://${LONG_HOST}/a`, '"app://…", "z@example.org"'],
  [`https://${LONG_HOST}/a`, '"z@example.org"'],
  // A bare host is counted, and not named.
  [LONG_HOST, '"z@example.org"'],
  [`${LONG_HOST}:8080`, '"z@example.org"'],
  // One that is whole before the cut stays, and a path is no host.
  [
    `example.com/${"a.b".repeat(20)}`,
    `"example.com/${"a.b".repeat(20).slice(0, 45)}…", "z@example.org"`,
  ],
])("a name is never cut inside its host: %s", (name, said) => {
  assert.ok(
    lineTo([...paths(30, "team"), name, "z@example.org"], (each) =>
      [name, "z@example.org"].includes(each)
    ).includes(`. Some of it: guests ${said}`),
    lineTo([...paths(30, "team"), name, "z@example.org"])
  );
});

test("wherever a long host stands in a name, it is whole or not there", () => {
  for (let at = 0; at < 80; at += 1) {
    for (const sign of ["@", " ", "://"]) {
      const name = `${"n".repeat(at)}${sign}example.com.evil.example.net and more`;
      const read = lineTo([...paths(30, "team"), name], (one) => one === name);
      assert.ok(
        !read.includes("example.com") ||
          read.includes("example.com.evil.example.net"),
        read
      );
    }
  }
});

test("a name that comes again and again keeps no other out", () => {
  const changed = [...paths(300).fill("a.tf"), "b.tf"];
  assert.match(
    commit.line({ ...plain, changed }),
    /^301 files changed\. .*: files changed "a\.tf", "b\.tf"\. As/u
  );
});

test("a text that may be cut makes room for names before they go", () => {
  const read = commit.line({ ...crowded, message: "Tidy up ".repeat(40) });
  assert.match(read, /saying "Tidy.*…" \(320 characters\)\. More: /u);
  assert.match(read, /file deleted "state\/live\.tf"/u);
});

test("what always has to stand is never left out: without room for it the call is refused", () => {
  const branch = "b".repeat(200);
  const call_ = { ...crowded, branch };
  assert.equal(
    commit.line(call_),
    "This will be refused: it is too much to show you whole"
  );
  assert.equal(Schema.is(commit.input)(call_), false);
  assert.equal(Schema.is(commit.input)(crowded), true);
  // A long line that names nothing has no totals to begin with.
  const empty = { ...plain, branch: "b".repeat(250), changed: [] };
  assert.equal(Schema.is(commit.input)(empty), false);
});

/** A push, its words in three lengths, and what goes in the first round and in the second. */
const pushTo = (branch: string, note: string, reason: string) =>
  line`Push to ${bare(branch)}${mayGo(1, line`, noting ${cutSized(note)}`, own(", with a note"))}${mayGo(2, line`, because ${exact(reason)}`)}. ${shorter(own("It may deploy and merge what waits for it"), own("May deploy, merge what waits"), own("MAY DEPLOY, MERGE"))}`;
const pushes = askedWithTotals(
  Schema.Struct({
    branch: Schema.String,
    files: Schema.Array(Schema.String),
    note: Schema.String,
    reason: Schema.String,
  }),
  ({ branch, files, note, reason }) =>
    elseTotals(line`Change ${exactList(files)}`, {
      actsFor: { account: undefined },
      always: pushTo(branch, note, reason),
      parts: [named(files, "file")],
    }),
  undefined,
  "give the branch a shorter name"
);

const pushOf = (length: number) =>
  pushes.line({
    branch: `fix/${"b".repeat(length)}`,
    files: paths(20),
    note: "for the note ".repeat(20),
    reason: "it is late",
  });

test("the words get fewer first, then the first round goes, then the second, and the rest always stands", () => {
  const forms = [
    /^20 files\. Push to fix\/b+, noting "for.*, because "it is late"\. It may deploy and merge what waits for it\. More: /u,
    /, noting "for.*, because "it is late"\. May deploy, merge what waits\. More: /u,
    /b, with a note, because "it is late"\. May deploy, merge what waits\. More: /u,
    /b, with a note, because "it is late"\. MAY DEPLOY, MERGE\. More: /u,
    /b, with a note\. MAY DEPLOY, MERGE\. More: /u,
    /^This will be refused: give the branch a shorter name$/u,
  ];
  let at = 0;
  for (let length = 1; length < 240; length += 1) {
    const text = pushOf(length);
    assert.ok(text.length <= 256, text);
    if (forms[at]?.test(text) !== true) {
      at += 1;
    }
    assert.match(text, forms[at] ?? /^$/u);
  }
  assert.equal(at, forms.length - 1);
});

test("what may go never goes from a line that does not say that there is more", () => {
  const Note = Schema.Struct({ name: Schema.String, note: Schema.String });
  const lineIn = ({ name, note }: typeof Note.Type) =>
    line`Tell ${exact(name)}${mayGo(1, line`: ${exact(note)}`)}`;
  const given = { name: "Ada", note: "n".repeat(300) };
  assert.match(asked(Note, lineIn).line(given), /^This will be refused/u);
  const beside = askedWithTotals(Note, (input) =>
    elseTotals(lineIn(input), {
      always: line`Tell ${exact(input.name)}`,
      parts: [named([input.name], "person", "people")],
    })
  );
  assert.equal(beside.line(given), 'Tell "Ada". More: open the whole call');
});

test.each([
  ["team/engine", "team/engine"],
  ["src/a.ts", "src/a.ts"],
  ["@ada", "@ada"],
  ["team/other#12", "team/other#12"],
  ["https://example.com/a/4", "https://example.com/a/4"],
  // A word of the line, more than one name, the end of a sentence, and what nobody sees.
  ["now", '"now"'],
  ["a.ts, delete b.ts", '"a.ts, delete b.ts"'],
  ["a.ts.", '"a.ts."'],
  ["main.NOTHING-IS-DELETED", '"main.NOTHING-IS-DELETED"'],
  ["PLA-1234", "PLA-1234"],
  [
    "https://example.com@example.org/a/4",
    '"https://example.com@example.org/a/4"',
  ],
  ['a.b". As x', String.raw`"a.b\". As x"`],
  ["a.b\u2800c", String.raw`"a.b\u2800c"`],
  ["a.b\u00A0c", String.raw`"a.b\u00a0c"`],
  ["a.b\u202Ec", String.raw`"a.b\u202ec"`],
])("only what reads as one name goes without quotes: %s", (name, said) => {
  assert.equal(shown(bare(name)), said);
});

test("a piece says itself in the room that a line put together elsewhere gives it", () => {
  const unit = shorter(own(" characters"), nothing);
  const piece = line`${shorter(own("the event "), nothing)}${cutSized("Road trip ".repeat(25), unit)}`;
  assert.equal(
    inRoom(piece, { most: 20, words: 0 }),
    'the event "Road trip Road tr…" (250 characters)'
  );
  assert.equal(
    inRoom(piece, { most: 20, words: 1 }),
    '"Road trip Road tr…" (250)'
  );
});

test.each([
  ["c_team-1", "(id …c_team-1)"],
  ["a) deleted", '(id …"a) deleted")'],
])(
  "an id goes without quotes only when nothing else is in it: %s",
  (id, said) => {
    assert.equal(shown(line`(id …${plainId(id)})`), said);
  }
);

test("a function without totals asks for nothing more, and refuses what names too much", async () => {
  const strict = asked(Commit, ({ changed }) => line`${exactList(changed)}`);
  const contract = contractOf(strict.input);
  // Not even the gate's key is needed, nor a gate that knows of calls shown whole.
  gate.readsShownWhole = false;
  gate.allow(contract, plain, "s_1");
  assert.equal(await outcomeOf(plain, contract).then(reasonOf), "ran");
  assert.equal(Schema.is(strict.input)(crowded), false);
  assert.match(strict.line(crowded), /^This will be refused/u);
});

test("a line with totals is made with askedWithTotals only", () => {
  // @ts-expect-error -- `asked` takes no such line.
  const wrong = asked(Commit, lineOf);
  assert.throws(
    () => wrong.line(plain),
    /Fix: askedWithTotals\(<its struct>, <its line>\)/u
  );
  // Nor does its input take a call.
  assert.throws(() => Schema.decodeUnknownSync(wrong.input)(plain));
});

/** What a worker sets for itself, and what stands where it is not asked. */
const Greeting = Context.Reference("test/Greeting", { defaultValue: () => "" });
let hasStarted = false;

/** Functions whose line is another one at another time, or in another place. */
const CHANGING = {
  "a default from a service of the worker's": askedWithTotals(
    Schema.Struct({
      ...Commit.fields,
      message: Schema.String.pipe(
        Schema.withDecodingDefaultKey(
          Greeting.pipe(Effect.map((given) => given))
        )
      ),
    }),
    lineOf
  ),
  "the time, from Intl": askedWithTotals(Commit, (input) =>
    elseTotals(
      line`Commit at ${exact(new Intl.DateTimeFormat("en", { timeStyle: "full" }).format())}`,
      { always: line`Commit`, parts: [named(input.changed, "file")] }
    )
  ),
  "totals only at some times": askedWithTotals(Commit, (input) =>
    hasStarted ? lineOf(input) : line`Commit`
  ),
};

test.each(Object.entries(CHANGING))(
  "a function whose line can change has every call shown whole: %s",
  async (_, { input }) => {
    withGateKey();
    const contract = contractOf(input);
    hasStarted = false;
    gate.allow(contract, plain, "s_1");
    assert.equal(
      await outcomeOf(plain, contract).then(reasonOf),
      "not_shown_in_full"
    );
    assert.deepEqual(ran, []);
    gate.allowShownWhole(contract, plain, "s_1");
    assert.equal(await outcomeOf(plain, contract).then(reasonOf), "ran");
  }
);

test("an input made of another's has the line of its own, and what either says of it", () => {
  const plainInner = asked(Commit, ({ branch }) => line`To ${exact(branch)}`);
  const outer = askedWithTotals(plainInner.input, lineOf);
  assert.equal(lineHeldTo(outer.input.ast)?.(crowded), commit.line(crowded));
  const inners = [plainInner, commit].map(({ input }) =>
    canLeaveOut(asked(input, () => line`Commit`).input.ast)
  );
  assert.deepEqual(inners, [false, true]);
});

test("unshownFields holds the totals line to the contract too", async () => {
  const problems = await unshownFields({
    contract: commitFiles,
    crowd: {},
    held: {
      changed: "the line counts them, and the call runs only when shown whole",
      deleted: "the same",
    },
    lineOf: async (input) => await Promise.resolve(commit.line(input)),
    plain: crowded,
    samples: [{ account: "work" }, { branch: "dev" }, { message: "Bye" }],
  });
  assert.deepEqual(problems, []);
});

test("a contract that takes described by mistake has every call shown whole too", async () => {
  withGateKey();
  const mistaken = contractOf(commit.described);
  gate.allow(mistaken, plain, "s_1");
  const refused = await outcomeOf(plain, mistaken);
  assert.equal(reasonOf(refused), "not_shown_in_full");
  assert.deepEqual(ran, []);
  gate.allowShownWhole(mistaken, plain, "s_1");
  assert.equal(await outcomeOf(plain, mistaken).then(reasonOf), "ran");
});

const describes = (input: FunctionSpec<Committed, null, null>["input"]) =>
  describeContract({ ...commitFiles, input });

test("a describe function answers no line that its contract's input is not held to", () => {
  const other = askedWithTotals(Commit, lineOf);
  for (const input of [Commit, other.described, other.input]) {
    assert.throws(
      () => implementDescription(describes(input), commit.line),
      /test::commit::describe answers with the line of an asked\(…\) that did not make its input/u
    );
  }
  // The line of the same one is served, and so are words of the worker's own.
  for (const input of [commit.described, commit.input]) {
    assert.doesNotThrow(() =>
      implementDescription(describes(input), commit.line)
    );
  }
  assert.doesNotThrow(() =>
    implementDescription(describes(Commit), () => "Commit")
  );
});

test("a full line that would leave names out gives way to the totals", () => {
  const listed = askedWithTotals(Commit, ({ changed }) =>
    elseTotals(line`Change ${cutList(changed)}`, {
      always: line`Change files`,
      parts: [named(changed, "file")],
    })
  );
  const few = { ...plain, changed: ["a.tf", "b.tf"] };
  assert.equal(listed.line(few), 'Change "a.tf", "b.tf"');
  const more = { ...plain, changed: paths(12) };
  assert.match(listed.line(more), /^12 files\. Change files\. More: /u);
  // Without totals it fits, with how many more there are at its end.
  assert.match(
    asked(Commit, ({ changed }) => line`Change ${cutList(changed)}`).line(more),
    /and \d+ more$/u
  );
});

test("what is published of the input stays the same", () => {
  const published = JSON.stringify(
    Schema.toJsonSchemaDocument(commit.input).schema
  );
  assert.equal(
    published,
    JSON.stringify(Schema.toJsonSchemaDocument(takesOnly(Commit)).schema)
  );
  assert.equal(
    published,
    JSON.stringify(Schema.toJsonSchemaDocument(commit.described).schema)
  );
});

test("a thousand names take less than a second", () => {
  const many = {
    ...crowded,
    changed: paths(1000).toReversed(),
    deleted: paths(1000, "x".repeat(200)),
  };
  commit.line(many);
  const start = performance.now();
  const read = commit.line(many);
  const took = performance.now() - start;
  assert.match(read, /^1000 files deleted, 1000 files changed\. /u);
  assert.ok(took < 1000, `${took} ms`);
});
