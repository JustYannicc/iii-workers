// The worker on a scratch engine, against a stand-in podcast host on this machine: a public and a
// private feed followed, a new episode in each reaching a subscriber that knows only the event's
// id, and the private feed's key in none of the engine's logs or traces, nor in any answer.
//   pnpm engine --with cron --with database --with secrets --with web
//   PODCASTS_ALLOW_PRIVATE_ADDRESSES=1 pnpm --filter podcasts dev      (in another shell)
//   node --env-file=.env workers/podcasts/live/prove.ts
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as pause } from "node:timers/promises";

import { Schema } from "effect";
import { registerWorker } from "iii-sdk";

import { NewEpisode } from "../src/contracts.ts";
import { Feed } from "../src/shapes.ts";

const url = process.env.III_URL ?? "";
assert.match(url, /^ws:\/\/127\.0\.0\.1:(?!49134)\d+$/u, "a scratch engine");

const KEY = "pr1vatek3y0f8th3l1stener";
const run = Date.now().toString(36);
let guids = ["one"];
const feed = (title: string, key: string) => `<rss version="2.0"><channel>
  <title>${title}</title>${guids
    .map(
      (guid) => `<item><title>${title} ${guid}</title><guid>${run}${guid}</guid>
  <pubDate>${new Date().toUTCString()}</pubDate><description>Yours: https://x.example.com/${key}</description>
  <enclosure url="https://cdn.example.com/${guid}.mp3?t=${key}" type="audio/mpeg" length="9"/></item>`
    )
    .join("")}</channel></rss>`;
const host = createServer((request, response) => {
  const isPrivate = request.url?.includes(KEY) === true;
  response.end(isPrivate ? feed("Paid", KEY) : feed("Open", "open"));
});
host.listen(0, "127.0.0.1");
await once(host, "listening");
const { port } = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }))(
  host.address()
);
const at = (path: string) => `http://127.0.0.1:${port}/${run}/${path}`;

const probe = registerWorker(url, { workerName: `podcasts-probe-${run}` });
// Named as a console tab is, which the page's own functions ask for.
const page = registerWorker(url, { workerName: `browser:podcasts-${run}` });
const answers: string[] = [];
const ask = async <A>(
  schema: Schema.Codec<A, unknown>,
  function_id: string,
  payload: Schema.JsonObject,
  from = probe
) => {
  const answer: unknown = await from.call({ function_id, payload });
  answers.push(JSON.stringify(answer));
  return Schema.decodeUnknownSync(schema)(answer);
};
/** What the engine keeps, as text, to look for the key in. */
const kept = async (function_id: string, payload: Schema.JsonObject) =>
  JSON.stringify(await probe.call({ function_id, payload }));

const Delivered = Schema.Struct({ input: NewEpisode });
const got: (typeof NewEpisode.Type)[] = [];
const heard = `podcasts-probe-${run}::heard`;
probe.registerFunction(heard, (delivered: typeof Delivered.Encoded) => {
  const { input } = Schema.decodeSync(Delivered)(delivered);
  got.push(input);
  return null;
});
await probe
  .observe({ capture: ["input"], function_id: "podcasts::on-episode" }, heard)
  .ready();

const Look = Schema.Struct({
  codes: Schema.optionalKey(Schema.Array(Schema.String)),
  skipped: Schema.optionalKey(Schema.String),
});
/** One look for new episodes, as the worker makes by itself every poll_seconds. */
const look = async () => await ask(Look, "podcasts::on-episode::poll", {});
/** The first look records where now is; the worker hears of its observer a moment after it came. */
const firstLook = async (tries = 20): Promise<typeof Look.Type> => {
  const seen = await look();
  if (seen.skipped !== "nobody observes" || tries === 0) {
    return seen;
  }
  await pause(250);
  return await firstLook(tries - 1);
};
const Found = Schema.Struct({ new: Schema.Int });

const open = await ask(Feed, "podcasts::feeds::follow", {
  address: at("open.xml"),
  public: true,
});
const paid = await ask(
  Feed,
  "podcasts::feeds::add",
  { address: at(`rss/${KEY}`) },
  page
);
try {
  assert.deepEqual([open.private, paid.private], [false, true]);
  await assert.rejects(
    probe.call({
      function_id: "podcasts::feeds::add",
      payload: { address: at("open.xml") },
    }),
    /refused/u,
    "another worker may not call the page's function"
  );
  // Nobody observes a function that takes a typed address: it may be the person's key.
  await assert.rejects(
    probe
      .observe(
        { capture: ["input"], function_id: "podcasts::feeds::add" },
        heard
      )
      .ready(),
    "an address could be observed"
  );
  console.log("first look", await firstLook());
  guids = ["two", "one"];
  for (const { id } of [open, paid]) {
    // A feed just read is left alone for a minute: as if it were read long ago.
    // oxlint-disable-next-line no-await-in-loop -- one feed after the other, so their events come in this order
    await probe.call({
      function_id: "database::execute",
      payload: { params: [], sql: "UPDATE podcasts_feeds SET checked_ms = 1" },
    });
    // oxlint-disable-next-line no-await-in-loop -- as above
    const refreshed = await ask(Found, "podcasts::feeds::refresh", { id });
    assert.equal(refreshed.new, 1);
  }
  await look();
  await pause(1000);
  assert.deepEqual(
    got.map(({ feed_id, show, title }) => [feed_id, show, title]),
    [
      [open.id, "Open", "Open two"],
      [paid.id, undefined, undefined],
    ]
  );
  console.log("events", got);
  const places = {
    answers: [...answers, JSON.stringify(got)].join("\n"),
    database: await kept("database::query", {
      params: [],
      sql: "SELECT * FROM podcasts_feeds f JOIN podcasts_episodes e ON e.feed_id = f.id",
    }),
    logs: await kept("engine::logs::list", { limit: 1000 }),
    traces: await kept("engine::traces::list", {
      limit: 200,
      search_all_spans: true,
    }),
  };
  for (const [place, text] of Object.entries(places)) {
    assert.ok(
      text.includes("podcasts"),
      `${place} says something of the worker`
    );
    assert.equal(text.includes(KEY), false, `${place} holds the key`);
    console.log(`no key in ${place} (${text.length} characters read)`);
  }
} finally {
  // Nobody said yes, so an agent's way to delete is refused, and so is the page's to another worker.
  await assert.rejects(
    ask(Schema.Unknown, "podcasts::feeds::delete", {
      id: open.id,
      private_now: false,
      title_now: open.title,
    }),
    /approv/u
  );
  await assert.rejects(
    ask(Schema.Unknown, "podcasts::feeds::remove", {
      id: open.id,
      title: open.title,
    })
  );
  await Promise.all(
    [open, paid].map(
      async ({ id, title }) =>
        await ask(
          Schema.Unknown,
          "podcasts::feeds::remove",
          { id, title },
          page
        )
    )
  );
  host.closeAllConnections();
  host.close();
  await page.shutdown();
  await probe.shutdown();
}
// The SDK keeps the process alive after both workers are gone; what failed has thrown by here.
process.exit(0);
