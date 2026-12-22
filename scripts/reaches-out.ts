// What acts, as handler source reads: another worker, a backend, an approval or the person's own
// account, and for a check of the input or a refusal's note also running, combining or yielding
// anything. handler-source.ts, reaches-nobody.ts and on-behalf.ts read handlers with it.

/**
 * What a handler must not do before asking, and a refusing handler must not do at all, as it reads
 * in source: call another worker (`call(`, `iii.call(`, `client.call(`), ask the person or Connect
 * (`requirePersonApproval(`, `spend(`, `thePerson(`, `theOwnChat(`), or reach a backend through a client:
 * connect's kit (`service.send(`, `.sendForLimits(`, `.download(`), web-sessions (`session.run(`), `fetch(`, an
 * Effect `HttpClient` or `SqlClient`, any `<x>Client` service, or `.request(`, `.execute(`,
 * `.send(`, `.trigger(`, `.invoke(`, `.post(`, `.put(` on anything. It reads the handler's own
 * text, so a helper that does any of these out of sight is not seen.
 */
export const REACHES_OUT: readonly (readonly [string, RegExp])[] = [
  ["call(", /\bcall\(/u],
  ["requirePersonApproval(", /\brequirePersonApproval\(/u],
  ["spend(", /\bspend\(/u],
  ["thePerson(", /\bthePerson\(/u],
  ["theOwnChat(", /\btheOwnChat\(/u],
  ["fetch(", /\bfetch\(/u],
  [
    "a backend client (HttpClient, SqlClient, a <x>Client service)",
    /\b(?:HttpClient|SqlClient)\b|\byield\*\s+\w*Client\b/u,
  ],
  ["session.run(", /\bsession\.run\(/u],
  [
    "a backend request (.send, .download, .request, .execute, .trigger, .invoke, .post, .put)",
    /\.(?:send|sendForLimits|sendRaw|download|request|execute|trigger|invoke|post|put)\(/u,
  ],
];

/** What `handler` does that a function which only refuses must not. */
export const reachesOut = (handler: string): string[] =>
  REACHES_OUT.flatMap(([what, pattern]) =>
    pattern.test(handler) ? [what] : []
  );

/** What only acts: another worker or a backend, not an approval or the person's own account. */
export const ACTING = REACHES_OUT.filter(
  ([what]) =>
    what !== "requirePersonApproval(" &&
    what !== "spend(" &&
    what !== "thePerson(" &&
    what !== "theOwnChat("
);

/** What a check of the input must not do: run, combine or reach anything, only answer. */
export const CHECK_ACTS =
  /\byield\*|\bEffect\.(?:gen|promise|tryPromise|sync|try|suspend|flatMap|andThen|tap\w*|forEach|all|run\w*|async)\b/u;

/** What acts, for a check of the input and every helper it calls. */
export const CHECK_ACTING: readonly RegExp[] = [
  CHECK_ACTS,
  ...ACTING.map(([, pattern]) => pattern),
];
