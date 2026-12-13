import assert from "node:assert/strict";
import { test } from "node:test";

import {
  onBehalfProblems,
  unmarkedWrites,
  webWriteProblems,
} from "./on-behalf.ts";
import type { ActsFor } from "./on-behalf.ts";

const fn = (fields: Partial<ActsFor> = {}): ActsFor => ({
  approvedBy: undefined,
  errors: '{"_tag":{"const":"NeedsPersonApproval"}}',
  id: "shop::orders::place",
  name: "placeOrder",
  describes: true,
  event: false,
  onBehalf: "spends",
  readOnly: false,
  refuses: undefined,
  ...fields,
});

/** The handler of `placeOrder` with `body` inside its generator. */
const handler = (body: string, name = "placeOrder") =>
  `export const placeOrderLive = implement(${name}, (input) =>\n  Effect.gen(function* () {\n${body}\n  })\n);`;

const notFirst = /does not ask for the person's approval first/u;

await test("a spend whose handler asks first passes, pure code before it included", () => {
  assert.deepEqual(
    onBehalfProblems(
      [fn()],
      handler(
        "    const { account, ...shown } = input;\n    yield* requirePersonApproval(placeOrder);\n    return yield* service.send({ method: 'POST' });"
      )
    ),
    []
  );
  // A quote store's spend, by the contract or its id, across lines.
  assert.deepEqual(
    onBehalfProblems(
      [fn()],
      handler(
        "    const found = yield* store.spend(\n  placeOrder.id,\n  input, shown);"
      )
    ),
    []
  );
  // A handler without a generator: its first call is the approval.
  assert.deepEqual(
    onBehalfProblems(
      [fn()],
      "export const placeOrderLive = implement(placeOrder, (input) =>\n  requirePersonApproval(placeOrder).pipe(Effect.andThen(service.send(input)))\n);"
    ),
    []
  );
});

await test("before the approval, only what reaches nobody: the logger, Effect's log, consts from the input, a decode of it", () => {
  for (const before of [
    // The wide-event logger, taken and written.
    "    const log = yield* EvlogLogger;\n    log.set({ shop: { item: input.item, total: input.total } });\n    log.info({ step: input.item });",
    // Effect's own log and span annotation.
    "    yield* Effect.logInfo(input.item);\n    yield* Effect.annotateCurrentSpan(input.item);",
    // Consts bound from the input, and a pure decode of it.
    "    const { item, ...rest } = input;\n    const order = yield* Schema.decodeUnknownEffect(Order)(rest);",
  ]) {
    assert.deepEqual(
      onBehalfProblems(
        [fn()],
        handler(
          `${before}\n    yield* requirePersonApproval(placeOrder);\n    return yield* service.send({});`
        )
      ),
      [],
      before
    );
  }
});

await test("anything else before the approval acts and fails: a call, a client, any other yield*", () => {
  for (const [before, says] of [
    [
      "const sent = yield* call(other, input);",
      /it reaches out \(call\(\) first/u,
    ],
    [
      "const http = yield* HttpClient.HttpClient;",
      /it reaches out \(a backend client/u,
    ],
    ["yield* note(input);", /it does `yield\* note\(input\)` first/u],
    // A logger write that calls something, or a write through a name that is not the logger.
    [
      "const log = yield* EvlogLogger;\n    log.set({ at: clock.now() });",
      /it does `log\.set/u,
    ],
    ["other.set({ item: input.item });", /it does `other\.set/u],
    // A const from something other than the input.
    [
      "const cart = yield* currentCart(input);",
      /it does `const cart = yield\* currentCart/u,
    ],
  ] as const) {
    const [problem] = onBehalfProblems(
      [fn()],
      handler(`    ${before}\n    yield* requirePersonApproval(placeOrder);`)
    );
    assert.match(problem ?? "", says, before);
    assert.match(
      problem ?? "",
      /Before the approval a handler may only take and write the wide-event logger/u
    );
  }
});

await test("an approval whose refusal is recovered fails; tap… may note it", () => {
  for (const after of [
    ".pipe(Effect.ignore)",
    '.pipe(Effect.catchTag("NeedsPersonApproval", () => Effect.void))',
    ".pipe(Effect.orElse(() => Effect.void))",
    ".pipe(Effect.either)",
    ".pipe(Effect.exit)",
    ".pipe(Effect.option)",
    ".pipe(Effect.match({ onFailure: () => 0, onSuccess: () => 1 }))",
  ]) {
    const [problem] = onBehalfProblems(
      [fn()],
      handler(
        `    yield* requirePersonApproval(placeOrder)${after};\n    return yield* service.send({});`
      )
    );
    assert.match(problem ?? "", /it follows the approval with `/u, after);
  }
  // Noting a refused approval in the log recovers nothing.
  assert.deepEqual(
    onBehalfProblems(
      [fn()],
      handler(
        '    yield* requirePersonApproval(placeOrder).pipe(Effect.tapError((refused) => Effect.logWarning("refused", refused.reason)));\n    return yield* service.send({});'
      )
    ),
    []
  );
  // Without a generator too.
  assert.match(
    onBehalfProblems(
      [fn()],
      "export const placeOrderLive = implement(placeOrder, (input) =>\n  requirePersonApproval(placeOrder).pipe(Effect.ignore, Effect.andThen(service.send(input)))\n);"
    )[0] ?? "",
    /it follows the approval with/u
  );
});

await test("only taps may follow the approval call: what passes today without recovering fails too", () => {
  for (const after of [
    ".pipe(Effect.flip)",
    ".pipe(Effect.forkChild)",
    ".pipe(Effect.when(() => false))",
    ".pipe(Effect.timeoutOption(0))",
    ".pipe(Effect.raceFirst(Effect.void))",
    ".pipe(Effect.tapError(Effect.void), Effect.flip)",
    ".pipe(Effect.tap(note)).pipe(Effect.forkChild)",
    ", submitOrder(input)",
  ]) {
    for (const ask of [
      "requirePersonApproval(placeOrder)",
      "store.spend(placeOrder, input, shown)",
    ]) {
      const [problem] = onBehalfProblems(
        [fn()],
        handler(
          `    yield* ${ask}${after};\n    return yield* service.send({});`
        )
      );
      assert.match(
        problem ?? "",
        /it follows the approval with `.+`, which can let a refused call go on/u,
        `${ask}${after}`
      );
    }
  }
  // A wrapper around the approval is something done before it.
  assert.match(
    onBehalfProblems(
      [fn()],
      handler(
        "    yield* Effect.forkChild(requirePersonApproval(placeOrder));\n    return yield* service.send({});"
      )
    )[0] ?? "",
    notFirst
  );
  // Without a generator, only taps and what runs on success follow it.
  assert.match(
    onBehalfProblems(
      [fn()],
      "export const placeOrderLive = implement(placeOrder, (input) =>\n  requirePersonApproval(placeOrder).pipe(Effect.flip, Effect.andThen(service.send(input)))\n);"
    )[0] ?? "",
    /it follows the approval with/u
  );
  // A plain call, a tap and a tapError that logs pass; so does a quote store's spend bound to a const.
  for (const statement of [
    "yield* requirePersonApproval(placeOrder)",
    "const proof = yield* requirePersonApproval(placeOrder)",
    "yield* requirePersonApproval(placeOrder).pipe(Effect.tapError((refused) => Effect.logInfo(refused.reason)))",
    "yield* requirePersonApproval(placeOrder).pipe(Effect.tap(() => note(input)), Effect.tapError(Effect.logWarning(input.item)))",
    'const offer = yield* store.spend(placeOrder, input, shown).pipe(Effect.tapErrorTag("QuoteRefused", (refused) => Effect.annotateCurrentSpan(refused.reason)))',
  ]) {
    assert.deepEqual(
      onBehalfProblems(
        [fn()],
        handler(`    ${statement};\n    return yield* service.send({});`)
      ),
      [],
      statement
    );
  }
});

await test("a plain call before the approval fails, yielded or not, and so does code before Effect.gen", () => {
  for (const before of [
    "submitOrder(account);",
    "Effect.runFork(send(input));",
    "void post(url).then(done);",
  ]) {
    assert.match(
      onBehalfProblems(
        [fn()],
        handler(`    ${before}\n    yield* requirePersonApproval(placeOrder);`)
      )[0] ?? "",
      /does not ask for the person's approval first/u,
      before
    );
  }
  assert.match(
    onBehalfProblems(
      [fn()],
      "export const placeOrderLive = implement(placeOrder, (input) => {\n  submitOrder(input);\n  return Effect.gen(function* () {\n    yield* requirePersonApproval(placeOrder);\n  });\n});"
    )[0] ?? "",
    /it does `\{ submitOrder\(input\)/u
  );
});

await test("a check of the input that only answers Effect.void or Effect.fail may come first", () => {
  // The worker's own pure helper, as aws's credentialAt is.
  const check = (body: string) =>
    `const credentialAt = (args) => (KEY.test(args.text) ? "text" : undefined);\nconst noCredential = (args) => {\n  ${body}\n};\n${handler("    yield* noCredential(input.arguments);\n    yield* requirePersonApproval(placeOrder);")}`;
  assert.deepEqual(
    onBehalfProblems(
      [fn()],
      check(
        "const field = credentialAt(args);\n  return field === undefined ? Effect.void : Effect.fail(new CredentialInArguments({ field }));"
      )
    ),
    []
  );
  // A "check" that reaches out, yields or runs is no check.
  for (const body of [
    "return fetch(args.url).then(() => Effect.void);",
    "return Effect.gen(function* () { yield* send(args); });",
    "return Effect.tryPromise(() => post(args)).pipe(Effect.andThen(Effect.void));",
  ]) {
    assert.match(
      onBehalfProblems([fn()], check(body))[0] ?? "",
      /it (?:does|reaches out)/u,
      body
    );
  }
  // Every return and every branch is exactly Effect.void or Effect.fail(new …): one that merely
  // mentions Effect.void is no check.
  for (const body of [
    "return args === undefined ? Effect.void : submitOrder(args);",
    "return Effect.zip(Effect.void, submitOrder(args));",
    "if (args === undefined) { return submitOrder(args); }\n  return Effect.void;",
    "if (args === undefined) return Effect.void;\n  return Effect.fail(build(args));",
    "submitOrder(args);\n  return Effect.void;",
    "const field = credentialAt(args);",
  ]) {
    assert.match(
      onBehalfProblems([fn()], check(body))[0] ?? "",
      /it does `yield\* noCredential\(input\.arguments\)` first/u,
      body
    );
  }
  // An arrow with an expression body, nested ternaries and an early return pass.
  for (const definition of [
    'const noCredential = (args) =>\n  args.secret === undefined ? Effect.void : Effect.fail(new CredentialInArguments({ field: "secret" }));',
    "const noCredential = (args: JsonObject): Effect.Effect<void, Hidden> =>\n  args.a ? Effect.fail(new Hidden({ at: 1 })) : (args.b ? Effect.fail(new Hidden({ at: 2 })) : Effect.void);",
    "const noCredential = (args) => {\n  if (args.secret !== undefined) {\n    return Effect.fail(new CredentialInArguments({ field: args.secret }));\n  }\n  return Effect.void;\n};",
  ]) {
    assert.deepEqual(
      onBehalfProblems(
        [fn()],
        `${definition}\n${handler("    yield* noCredential(input.arguments);\n    yield* requirePersonApproval(placeOrder);")}`
      ),
      [],
      definition
    );
  }
  // A check given something other than the input is no check of the input.
  assert.match(
    onBehalfProblems(
      [fn()],
      `const ok = () => Effect.void;\n${handler("    yield* ok(cart);\n    yield* requirePersonApproval(placeOrder);")}`
    )[0] ?? "",
    /it does `yield\* ok\(cart\)` first/u
  );
});

await test("a physical act asks the person the way a spend does", () => {
  const unlock = fn({ id: "home::doors::unlock", onBehalf: "acts_physically" });
  assert.deepEqual(
    onBehalfProblems(
      [unlock],
      handler("    yield* requirePersonApproval(placeOrder);")
    ),
    []
  );
  assert.match(
    onBehalfProblems(
      [unlock],
      handler("    yield* call(unlockDoor, input);")
    )[0] ?? "",
    /marked onBehalf: "acts_physically", but its handler .* does not ask for the person's approval first/u
  );
});

await test("a spend that never asks, or cannot fail for it, is named", () => {
  assert.match(
    onBehalfProblems([fn()], handler("    yield* send(order);"))[0] ?? "",
    notFirst
  );
  assert.match(
    onBehalfProblems(
      [fn({ errors: "{}" })],
      handler("    yield* requirePersonApproval(placeOrder);")
    )[0] ?? "",
    /NeedsPersonApproval is not among its failures/u
  );
  // Another contract's approval does not count for this one.
  assert.match(
    onBehalfProblems(
      [fn()],
      handler("    yield* requirePersonApproval(placeOrderAgain);")
    )[0] ?? "",
    notFirst
  );
  // No handler at all.
  assert.match(
    onBehalfProblems([fn()], "")[0] ?? "",
    /no handler implement\(placeOrder, …\) is in its source/u
  );
});

await test("an approval later, in a branch, in a string, in a comment or outside the handler is no approval", () => {
  for (const body of [
    // After a send.
    "    const sent = yield* service.send({ method: 'POST' });\n    yield* requirePersonApproval(placeOrder);",
    // After a helper that may send.
    "    yield* placeAtShop(input);\n    yield* requirePersonApproval(placeOrder);",
    // Only in a branch.
    "    if (input.total > 0) {\n      yield* requirePersonApproval(placeOrder);\n    }\n    return yield* service.send({});",
    // Inside a later step of its first statement.
    "    yield* note(input).pipe(Effect.andThen(requirePersonApproval(placeOrder)));",
    // In a string or a comment.
    '    yield* log("requirePersonApproval(placeOrder)");\n    return yield* service.send({});',
    "    // yield* requirePersonApproval(placeOrder);\n    /* requirePersonApproval(placeOrder) */\n    return yield* service.send({});",
  ]) {
    assert.match(
      onBehalfProblems([fn()], handler(body))[0] ?? "",
      notFirst,
      body
    );
  }
  // Outside the handler, in a function nobody calls.
  assert.match(
    onBehalfProblems(
      [fn()],
      `${handler("    return yield* service.send({});")}\nconst unused = () => requirePersonApproval(placeOrder);`
    )[0] ?? "",
    notFirst
  );
  // Without a generator, an approval in a later step.
  assert.match(
    onBehalfProblems(
      [fn()],
      "export const placeOrderLive = implement(placeOrder, (input) =>\n  refused(input).pipe(Effect.tap(() => requirePersonApproval(placeOrder)))\n);"
    )[0] ?? "",
    notFirst
  );
});

await test("calling a worker or a backend before the approval is named, whatever the call is called", () => {
  for (const [line, what] of [
    ["const sent = iii.call(order);", "call("],
    ["const sent = client.call(order);", "call("],
    ["const sent = engine.trigger(order);", "backend request"],
    ["const sent = api.invoke(order);", "backend request"],
    ["const sent = http.post(url, order);", "backend request"],
    ["const sent = http.put(url, order);", "backend request"],
  ] as const) {
    const [problem] = onBehalfProblems(
      [fn()],
      handler(`    ${line}\n    yield* requirePersonApproval(placeOrder);`)
    );
    assert.match(problem ?? "", /it reaches out \(/u, line);
    assert.ok(problem?.includes(what) === true, `${line}: ${problem ?? ""}`);
  }
});

await test("every handler of the function is read: a decoy before the real one hides nothing", () => {
  const decoy = handler("    yield* requirePersonApproval(placeOrder);");
  const real = handler("    return yield* service.send({ method: 'POST' });");
  assert.match(
    onBehalfProblems([fn()], `${decoy}\n${real}`)[0] ?? "",
    notFirst
  );
  assert.deepEqual(onBehalfProblems([fn()], `${decoy}\n${decoy}`), []);
});

await test("a spend without a describe line is named", () => {
  const [missing] = onBehalfProblems(
    [fn({ describes: false })],
    handler("    yield* requirePersonApproval(placeOrder);")
  );
  assert.match(missing ?? "", /names no describe function/u);
});

await test("a message to the person themselves takes the recipient from thePerson, in its own handler", () => {
  const remind = fn({
    errors: "{}",
    name: "remind",
    onBehalf: "sends_to_person",
  });
  assert.deepEqual(
    onBehalfProblems(
      [remind],
      "export const remindLive = implement(remind, () => thePerson({ service }));"
    ),
    []
  );
  // thePerson somewhere else in the worker does not count for this function.
  assert.equal(
    onBehalfProblems(
      [remind],
      "export const remindLive = implement(remind, () => send(input.to));\nexport const otherLive = implement(other, () => thePerson({ service }));"
    ).length,
    1
  );
  assert.match(
    onBehalfProblems([remind], "send(input.to)")[0] ?? "",
    /thePerson/u
  );
});

await test("a function that asks for approval without the mark is named", () => {
  const [unmarked] = onBehalfProblems(
    [fn({ onBehalf: undefined })],
    "yield* requirePersonApproval(placeOrder);"
  );
  assert.match(
    unmarked ?? "",
    /is not marked "spends", "sends" or "acts_physically"/u
  );
  // Nobody's name and a person's approval do not go together.
  assert.equal(
    onBehalfProblems(
      [fn({ onBehalf: "nobody_else" })],
      "yield* requirePersonApproval(placeOrder);"
    ).length,
    1
  );
  assert.deepEqual(onBehalfProblems([fn({ onBehalf: undefined })], ""), []);
});

const refusing = fn({ refuses: "Ordering is not offered yet" });
/** A refusing handler, as person-approval's `refusing` writes it, with `line` inside it. */
const refuser = (line = "") =>
  `export const placeOrderLive = implement(\n  placeOrder,\n  refusing(placeOrder, (input) => {\n    ${line}\n    return new NotOffered({ route: "checkout" });\n  })\n);`;

await test("a spend that refuses through refusing() needs no approval call", () => {
  assert.deepEqual(onBehalfProblems([refusing], refuser()), []);
  // What another handler or the next file does is not this handler's.
  assert.deepEqual(
    onBehalfProblems(
      [refusing],
      `${refuser()}\nexport const listLive = implement(list, () => call(other, {}));\nconst helper = () => fetch(url);`
    ),
    []
  );
  // It keeps its failure and its describe line.
  assert.equal(
    onBehalfProblems(
      [fn({ ...refusing, describes: false, errors: "{}" })],
      refuser()
    ).length,
    2
  );
});

await test("with refuses removed, the approval call is required again", () => {
  const [missing, ...rest] = onBehalfProblems([fn()], refuser());
  assert.equal(rest.length, 0);
  assert.match(
    missing ?? "",
    /does not ask for the person's approval first.*say why in its contract with refuses/u
  );
});

await test("a function marked refuses whose handler still sends fails", () => {
  // It says it refuses, yet its handler goes through connect and sends.
  const problems = onBehalfProblems(
    [refusing],
    handler(
      "    return yield* call(connectRequest, { method: 'POST', service });"
    )
  );
  assert.equal(problems.length, 2);
  assert.match(
    problems[0] ?? "",
    /a handler of it is not refusing\(placeOrder, …\)/u
  );
  assert.match(problems[1] ?? "", /reaches out: call\(/u);
});

await test("a refusing function is served only by refusing(), every handler of it", () => {
  const [problem, ...rest] = onBehalfProblems(
    [refusing],
    "export const placeOrderLive = implement(placeOrder, () => Effect.fail(new NotOffered({})));"
  );
  assert.equal(rest.length, 0);
  assert.match(
    problem ?? "",
    /a handler of it is not refusing\(placeOrder, …\)\. Fix: `implement\(placeOrder, refusing\(placeOrder,/u
  );
  // Another contract's refusing() does not count for this one.
  assert.equal(
    onBehalfProblems(
      [refusing],
      "implement(placeOrder, refusing(placeOrderAgain, () => new NotOffered({})))"
    ).length,
    1
  );
  // A refusing() handler beside one that is not: the second is named.
  assert.match(
    onBehalfProblems(
      [refusing],
      `${refuser()}\nexport const otherLive = implement(placeOrder, () => Effect.fail(new NotOffered({})));`
    )[0] ?? "",
    /a handler of it is not refusing/u
  );
  assert.match(
    onBehalfProblems([refusing], "")[0] ?? "",
    /no handler serves it/u
  );
});

await test("a refusing handler that reaches a worker, the person or a backend is named", () => {
  for (const [line, what] of [
    ["call(connectRequest, { service });", "call("],
    ["requirePersonApproval(placeOrder);", "requirePersonApproval("],
    ["store.spend(placeOrder, input, shown);", "spend("],
    ["thePerson({ service });", "thePerson("],
    [
      "service.send({ method: 'POST', path: '/v1/orders' });",
      "backend request",
    ],
    ["service.download({ path: '/v1/receipt' });", "backend request"],
    ["session.run({ account, steps });", "session.run("],
    ["fetch(url);", "fetch("],
    ["HttpClient.execute(request);", "backend client"],
    ["const api = yield* OperatorClient;", "backend client"],
  ] as const) {
    const [problem, ...rest] = onBehalfProblems([refusing], refuser(line));
    assert.equal(rest.length, 0, line);
    assert.ok(
      problem?.includes(what) === true,
      `${line}: ${problem ?? "no problem"}`
    );
    assert.match(
      problem ?? "",
      /reaches out: .*Fix: refuse before anything else.*or drop refuses and ask for the person's approval/u
    );
  }
  // An approval asked for outside the handler would never run either.
  assert.match(
    onBehalfProblems(
      [refusing],
      `${refuser()}\nconst ask = () => requirePersonApproval(placeOrder);`
    )[0] ?? "",
    /requirePersonApproval\(placeOrder\) or spend\(placeOrder, …\) elsewhere/u
  );
});

await test("a write without a mark is unmarked; reads and events are not, internal and app-only ones are", () => {
  assert.deepEqual(
    unmarkedWrites([
      fn({ id: "shop::b", onBehalf: undefined }),
      fn({ id: "shop::a", onBehalf: undefined }),
      fn({ id: "shop::marked", onBehalf: "nobody_else" }),
      fn({ id: "shop::read", onBehalf: undefined, readOnly: true }),
      fn({ id: "shop::event", onBehalf: undefined, event: true }),
    ]),
    ["shop::a", "shop::b"]
  );
});

await test("a nobody_else or sends_to_person write may refuse while its route is not built, as a spend does", () => {
  for (const onBehalf of ["nobody_else", "sends_to_person"] as const) {
    const write = fn({
      describes: false,
      errors: "{}",
      onBehalf,
      refuses: "Not built yet",
    });
    // Served by refusing() alone, it needs no approval, no thePerson and no describe line.
    assert.deepEqual(onBehalfProblems([write], refuser()), [], onBehalf);
    // A handler that is not refusing() or that reaches out fails, as for a spend.
    const problems = onBehalfProblems(
      [write],
      handler("    return yield* call(connectRequest, { method: 'POST' });")
    );
    assert.match(
      problems[0] ?? "",
      /a handler of it is not refusing\(placeOrder, …\)/u,
      onBehalf
    );
    assert.match(problems[1] ?? "", /reaches out: call\(/u, onBehalf);
  }
});

/** One file of a worker on web-sessions, holding `body` after its imports. */
const onSite = (body: string) => [
  {
    path: "src/functions.ts",
    text: `import { defineSite } from "web-sessions/site";\n${body}`,
  },
];

/** What the rule names in one such file, as one text. */
const named = (body: string) =>
  webWriteProblems([fn()], onSite(body)).join("\n");

await test("a marked handler in a worker on web-sessions makes no json call that is not a GET", () => {
  assert.match(
    named(
      'implement(placeOrder, () => shop.json({ method: "POST", path: "/order" }));'
    ),
    /a POST json call/u
  );
  // A method it cannot read is refused too: a constant, a variable, a computed value.
  assert.match(
    named(
      'const m = "POST";\nimplement(placeOrder, () => shop.json({ method: m, path: "/order" }));'
    ),
    /whose method it cannot read/u
  );
  // Read from code, not text: a call in a comment, a string or a regex is no call.
  assert.equal(
    named(
      'implement(placeOrder, () => { // shop.json({ method: "POST" })\n const s = \'shop.json({ method: "POST" })\'; const r = /json\\({ method: "POST" }\\)/; return shop.json({ method: "GET", path: "/cart" }); });'
    ),
    ""
  );
});

await test("an unmarked write, and a worker off web-sessions, post as they do", () => {
  // A write that is the person's alone (a free enrolment) is an unmarked function.
  assert.deepEqual(
    webWriteProblems(
      [fn({ onBehalf: undefined })],
      onSite(
        'implement(placeOrder, () => shop.json({ method: "POST", path: "/enrol" }));'
      )
    ),
    []
  );
  // A service that posts to its own API through Connect is not writing through a site's pages.
  assert.deepEqual(
    webWriteProblems(
      [fn()],
      [
        {
          path: "src/functions.ts",
          text: 'implement(placeOrder, () => request({ method: "POST", path: "/orders" }));',
        },
      ]
    ),
    []
  );
});

await test("a tap on the refusal may only log it: one that sends, calls or writes elsewhere fails", () => {
  for (const tap of [
    "Effect.tapError(() => service.send({ to: input.to }))",
    "Effect.tapError(() => note(input))",
    "Effect.tapError(note)",
    "Effect.tapCause(() => call(other, input))",
    "Effect.tapError(() => Effect.logWarning(describe(input)))",
    "Effect.tapError(() => Effect.sync(() => store.set({ refused: input.item })))",
    "Effect.tapBoth({ onFailure: () => service.send({}), onSuccess: () => Effect.void })",
  ]) {
    assert.match(
      onBehalfProblems(
        [fn()],
        handler(
          `    yield* requirePersonApproval(placeOrder).pipe(${tap});\n    return yield* service.send({});`
        )
      )[0] ?? "",
      /it follows the approval with `.+`, which can let a refused call go on/u,
      tap
    );
  }
  // Without a generator too.
  assert.match(
    onBehalfProblems(
      [fn()],
      "export const placeOrderLive = implement(placeOrder, (input) =>\n  requirePersonApproval(placeOrder).pipe(Effect.tapError(() => service.send({})), Effect.andThen(service.send(input)))\n);"
    )[0] ?? "",
    /it follows the approval with/u
  );
  // A logger the handler took may be written; Effect.tap, which runs on success only, is not limited.
  assert.deepEqual(
    onBehalfProblems(
      [fn()],
      handler(
        "    const log = yield* EvlogLogger;\n    yield* requirePersonApproval(placeOrder).pipe(Effect.tapError((refused) => Effect.sync(() => log.set({ refused: refused.reason }))), Effect.tap(() => service.send({})));"
      )
    ),
    []
  );
});
