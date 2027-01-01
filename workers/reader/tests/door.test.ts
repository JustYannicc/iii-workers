// What web::fetch gets back when it asks the reader: its own envelope, a timeout that says to call
// again, or a pass back to its plain fetch. Stand-ins for the workers and tools behind it.
import assert from "node:assert/strict";

import { Deferred, Effect } from "effect";
import { MediaFailed } from "media/contracts";
import { test } from "vitest";
import type { TestContext } from "vitest";

import type { Read } from "../src/contracts.ts";
import { byteWindow, waitSecondsFor } from "../src/door.ts";
import type { Kept } from "../src/reading.ts";
import { Trouble } from "../src/trouble.ts";
import {
  html,
  makeWorld,
  page,
  prose,
  redirect,
  transcribed,
} from "./harness.ts";

/**
 * A world as the door sees it on an engine: the reader's host refuses private addresses (web's
 * own guard is never undercut), and web hands the requests over.
 */
const makeDoorWorld = async (
  t: TestContext,
  world: Parameters<typeof makeWorld>[1] = {}
) =>
  await makeWorld(t, {
    ...world,
    host: { allowPrivateAddresses: false, ...world?.host },
  });

type Answer = Awaited<
  ReturnType<Awaited<ReturnType<typeof makeWorld>>["askWeb"]>
>;

const envelope = (answer: Answer): Read => {
  assert.ok(
    answer._tag === "Success" && "ok" in answer.success && answer.success.ok,
    JSON.stringify(answer)
  );
  return answer.success;
};

const passed = (answer: Answer) => {
  assert.ok(answer._tag === "Success");
  assert.deepEqual(answer.success, { pass: true });
};

/** The door's answer for a first window it could not read: why, for web to set beside its fetch. */
const failedWith = (answer: Answer, error: string) => {
  assert.ok(answer._tag === "Success", JSON.stringify(answer));
  const said = answer.success;
  assert.ok("ok" in said && !said.ok, JSON.stringify(said));
  assert.equal("error" in said ? said.error : null, error);
};

const VIDEO = "https://www.youtube.com/watch?v=jNQXAC9IVRw";
const article = () => Effect.succeed(page(html(prose(300))));
const thinPage = () =>
  Effect.succeed(page(html("<p>Only a few words here.</p>")));

test("a page comes back as web::fetch's envelope, the text under its title and source", async (t) => {
  const world = await makeDoorWorld(t, { fetch: article });
  const read = envelope(await world.askWeb({ url: "https://example.org/a" }));
  assert.equal(read.status, 200);
  assert.equal(read.transformed, "markdown");
  assert.equal(read.content_type, "text/markdown");
  assert.equal(read.bytes_truncated, false);
  assert.equal(read.redirect_chain, undefined);
  assert.match(
    read.body,
    /^# A page\n\nPage · .*— https:\/\/example\.org\/a\nRead \d{4}-\d\d-\d\d \d\d:\d\d UTC\. .*fresh: true.*\n\n/u
  );
  assert.match(read.body, /word0 word1/u);
});

test("a kept page says when it was read, the same in every window, and fresh: true reads it again", async (t) => {
  const url = "https://example.org/kept-since-yesterday";
  const kept = new Map<string, Kept>();
  const before = await makeDoorWorld(t, { fetch: article, kept });
  envelope(await before.askWeb({ url }));
  // The same read, kept for 20 of the 24 hours a page is kept.
  const readAt = new Date(Date.now() - 20 * 3_600_000).toISOString();
  const world = await makeDoorWorld(t, {
    fetch: article,
    kept: new Map([...kept].map(([id, copy]) => [id, { ...copy, readAt }])),
  });
  const line = `\nRead ${readAt.slice(0, 10)} ${readAt.slice(11, 16)} UTC. `;
  const copy = envelope(await world.askWeb({ url }));
  assert.ok(copy.body.includes(line), copy.body.slice(0, 300));
  const first = envelope(
    await world.askWeb({ max_bytes: 1000, offset: 0, url })
  );
  const next = first.next_offset ?? 0;
  assert.ok(next > 0);
  const second = envelope(await world.askWeb({ offset: next, url }));
  assert.equal(`${first.body}${second.body}`, copy.body);

  const fresh = envelope(await world.askWeb({ fresh: true, url }));
  assert.match(fresh.body, /\nRead \d{4}-\d\d-\d\d \d\d:\d\d UTC\. /u);
  assert.ok(!fresh.body.includes(line));
});

test("a PDF comes back as its text", async (t) => {
  const world = await makeDoorWorld(t, {
    fetch: () =>
      Effect.succeed(page("%PDF-1.5 ...", { contentType: "application/pdf" })),
  });
  const read = envelope(
    await world.askWeb({ url: "https://example.org/paper.pdf" })
  );
  assert.match(read.body, /^PDF · /mu);
  assert.match(read.body, /Its text\./u);
});

test("a video comes back as its transcript", async (t) => {
  const world = await makeDoorWorld(t, {
    media: () => Effect.succeed(transcribed()),
  });
  const read = envelope(await world.askWeb({ url: VIDEO }));
  assert.match(read.body, /^# Me at the zoo/u);
  assert.match(read.body, /Video, its transcript · YouTube · by jawed/u);
  // A transcript does not change: when it was read, and nothing about reading it again.
  assert.match(read.body, /\nRead \d{4}-\d\d-\d\d \d\d:\d\d UTC\.\n/u);
  // With the time of each paragraph, so a caller can cite where it is said.
  assert.match(read.body, /\[0:01\] here we are/u);
});

test("an office file or e-book comes back as its text", async (t) => {
  const world = await makeDoorWorld(t, {
    fetch: () =>
      Effect.succeed(
        page("PK...", {
          contentType:
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        })
      ),
  });
  const read = envelope(
    await world.askWeb({ url: "https://example.org/report.docx" })
  );
  assert.match(read.body, /^Document · /mu);
  assert.match(read.body, /Its text\./u);
});

test("a page drawn by its scripts comes back as the browser rendered it", async (t) => {
  const world = await makeDoorWorld(t, {
    fetch: () => Effect.succeed(page(html("<p>Loading</p>"))),
    render: (url) =>
      Effect.succeed({ html: html(prose(300)), status: 200, url }),
  });
  const read = envelope(await world.askWeb({ url: "https://example.org/app" }));
  assert.match(read.body, /word299/u);
  assert.equal(world.calls.render, 1);
});

test("plain text comes back as it is", async (t) => {
  const world = await makeDoorWorld(t, {
    fetch: () =>
      Effect.succeed(page("line one\nline two", { contentType: "text/plain" })),
  });
  const read = envelope(
    await world.askWeb({ url: "https://example.org/a.txt" })
  );
  assert.match(read.body, /line one\nline two/u);
});

test("a post on X comes back with who wrote it and its words", async (t) => {
  const world = await makeDoorWorld(t, {
    fetch: (url) =>
      url.startsWith("https://api.fxtwitter.com/")
        ? Effect.succeed(
            page(
              JSON.stringify({
                status: {
                  author: { name: "jack", screen_name: "jack" },
                  created_timestamp: 1_142_974_214,
                  id: "20",
                  text: "just setting up my twttr",
                },
                thread: [],
              }),
              { contentType: "application/json" }
            )
          )
        : Effect.succeed(page(html("<p>Log in to X</p>"))),
  });
  const read = envelope(
    await world.askWeb({ url: "https://x.com/jack/status/20" })
  );
  assert.match(read.body, /^Post · /mu);
  assert.match(read.body, /just setting up my twttr/u);
  assert.match(read.body, /jack \(@jack\)/u);
});

test("a link that redirects says where it came from", async (t) => {
  const world = await makeDoorWorld(t, {
    fetch: (url) =>
      url.endsWith("/old")
        ? Effect.succeed(redirect("https://example.org/new"))
        : article(),
  });
  const read = envelope(await world.askWeb({ url: "https://example.org/old" }));
  assert.deepEqual(read.redirect_chain, ["https://example.org/old"]);
  assert.equal(read.final_url, "https://example.org/new");
  assert.match(read.body, /— https:\/\/example\.org\/new/u);
});

test("a link that redirects twice lists every address on the way, as web does", async (t) => {
  const world = await makeDoorWorld(t, {
    fetch: (url) => {
      if (url.endsWith("/old")) {
        return Effect.succeed(redirect("https://example.org/older"));
      }
      return url.endsWith("/older")
        ? Effect.succeed(redirect("https://example.org/new"))
        : article();
    },
  });
  const read = envelope(await world.askWeb({ url: "https://example.org/old" }));
  assert.deepEqual(read.redirect_chain, [
    "https://example.org/old",
    "https://example.org/older",
  ]);
  assert.equal(read.final_url, "https://example.org/new");
});

test("a request for text is read too, and its answer says it is Markdown", async (t) => {
  const world = await makeDoorWorld(t, { fetch: article });
  const read = envelope(
    await world.askWeb({ format: "text", url: "https://example.org/a" })
  );
  assert.equal(read.content_type, "text/markdown");
  assert.equal(read.transformed, "markdown");
  assert.notDeepEqual(world.calls.fetched, []);
});

test("a video the media worker cannot read here says so, and what reads it, rather than passing", async (t) => {
  const world = await makeDoorWorld(t, {
    media: () =>
      Effect.fail(
        new MediaFailed({
          message:
            "A strict transcript starts no job here: its network is Podman's default. Hold the container to the internet in MEDIA_CONTAINER_ARGS (README, Network).",
          reason: "unavailable",
          steps: [],
          subject: "",
        })
      ),
  });
  const read = envelope(await world.askWeb({ url: VIDEO }));
  assert.match(read.body, /media::transcript/u);
  assert.match(read.body, /MEDIA_CONTAINER_ARGS/u);
  // The media worker's own words stay on the read's wide event.
  assert.doesNotMatch(read.body, /Podman's default/u);
  assert.equal(read.status, 200);
  // A short link that led to a video is answered the same way.
  const short = await makeDoorWorld(t, {
    fetch: () => Effect.succeed(redirect(VIDEO)),
    media: () =>
      Effect.fail(
        new MediaFailed({
          message: "no held network (MEDIA_CONTAINER_ARGS)",
          reason: "unavailable",
          steps: [],
          subject: "",
        })
      ),
  });
  const led = envelope(await short.askWeb({ url: "https://t.co/abc" }));
  assert.match(led.body, /media::transcript/u);
  // A page link that fails is said, and left to web's plain fetch.
  const gone = await makeDoorWorld(t, {
    fetch: () => Effect.succeed({ status: 404 }),
  });
  failedWith(
    await gone.askWeb({ url: "https://example.org/gone" }),
    "not_found"
  );
});

test("past the first window, a link read before and unreadable now is an error; one never read is passed", async (t) => {
  const url = "https://example.org/served-then-gone";
  // The reader reads it, and gives web its first window.
  const before = await makeDoorWorld(t, { fetch: article });
  envelope(await before.askWeb({ max_bytes: 400, offset: 0, url }));
  // Its kept copy is gone (a new store), and reading it again fails.
  const after = await makeDoorWorld(t, {
    fetch: () => Effect.succeed({ status: 403 }),
  });
  const later = await after.askWeb({ offset: 400, url });
  assert.ok(later._tag === "Success");
  assert.deepEqual(
    {
      error: "error" in later.success ? later.success.error : null,
      ok: "ok" in later.success ? later.success.ok : null,
    },
    { error: "failed", ok: false }
  );
  // A link the reader never read was web's own from the first window: passed again.
  const never = await makeDoorWorld(t, {
    fetch: () =>
      Effect.fail(new Trouble({ message: "it broke", reason: "failed" })),
  });
  passed(
    await never.askWeb({ offset: 400, url: "https://example.org/never-read" })
  );
});

test("past the first window, a page read again since is an error, and a note stays the note", async (t) => {
  const url = "https://example.org/read-again";
  const kept = new Map<string, Kept>();
  const first = await makeDoorWorld(t, { fetch: article, kept });
  envelope(await first.askWeb({ max_bytes: 400, offset: 0, url }));
  // The page was read again since: the kept copy is another read, an hour later.
  const readAgain = new Map(
    [...kept].map(([id, copy]) => [
      id,
      {
        ...copy,
        readAt: new Date(Date.parse(copy.readAt) + 3_600_000).toISOString(),
      },
    ])
  );
  const again = await makeDoorWorld(t, { fetch: article, kept: readAgain });
  const later = await again.askWeb({ offset: 400, url });
  assert.ok(later._tag === "Success");
  assert.equal("error" in later.success ? later.success.error : null, "failed");

  const video = "https://www.youtube.com/watch?v=noteStays01";
  const down = await makeDoorWorld(t, {
    media: () =>
      Effect.fail(
        new MediaFailed({
          message: "no held network (MEDIA_CONTAINER_ARGS)",
          reason: "unavailable",
          steps: [],
          subject: "",
        })
      ),
  });
  const note = envelope(
    await down.askWeb({ max_bytes: 40, offset: 0, url: video })
  );
  // The media worker can read it now; the caller paging through the note still gets the note.
  const up = await makeDoorWorld(t, {
    media: () => Effect.succeed(transcribed()),
  });
  const rest = envelope(
    await up.askWeb({
      max_bytes: 4000,
      offset: note.next_offset ?? 0,
      url: video,
    })
  );
  assert.match(`${note.body}${rest.body}`, /media::transcript/u);
  assert.equal(up.calls.media.length, 0);
});

test("a byte window is cut on characters, as web cuts its own, and always moves on", () => {
  assert.deepEqual(byteWindow("aé字😀", 0, 3, false), { next: 3, part: "aé" });
  assert.deepEqual(byteWindow("aé字😀", 1, 1, false), { next: 3, part: "é" });
  assert.deepEqual(byteWindow("aé字😀", 2, 4, false), { next: 6, part: "字" });
  assert.deepEqual(byteWindow("aé字😀", 6, 100, false), {
    next: null,
    part: "😀",
  });
  assert.deepEqual(byteWindow("aé字😀", 6, 100, true), {
    next: 10,
    part: "😀",
  });
  assert.deepEqual(byteWindow("aé字😀", 99, 10, false), {
    next: null,
    part: "",
  });
});

test("the text is held to max_bytes, note and all, and says it was cut", async (t) => {
  const world = await makeDoorWorld(t, {
    fetch: (url) =>
      Effect.succeed(
        url.endsWith("/wide")
          ? page("字".repeat(3000), { contentType: "text/plain" })
          : page(html(prose(5000)))
      ),
  });
  const asked = [
    ["https://example.org/long", 2000],
    ["https://example.org/long", 1000],
    ["https://example.org/wide", 1500],
  ] as const;
  const answers = await Promise.all(
    asked.map(async ([url, maxBytes]) => ({
      answer: await world.askWeb({ max_bytes: maxBytes, url }),
      maxBytes,
      url,
    }))
  );
  for (const { answer, maxBytes, url } of answers) {
    const read = envelope(answer);
    assert.equal(read.bytes_truncated, true);
    assert.match(read.body, /\[Content truncated at max_bytes[^\]]*\]$/u);
    assert.ok(
      Buffer.byteLength(read.body) <= maxBytes,
      `${url}: ${Buffer.byteLength(read.body)} bytes of ${maxBytes}`
    );
    assert.ok(!read.body.includes("\uFFFD"), "no character cut in two");
  }
});

test("with offset, the text comes in windows of at most max_bytes, each moving on, the heading above the first", async (t) => {
  const world = await makeDoorWorld(t, {
    fetch: () =>
      Effect.succeed(
        page(`${"字".repeat(1500)}\n${"a".repeat(2000)}`, {
          contentType: "text/plain",
        })
      ),
  });
  const url = "https://example.org/wide";
  const whole = envelope(await world.askWeb({ url }));
  assert.equal(whole.bytes_truncated, false);
  // Each window starts where the one before it ended, so they are asked one after another.
  const readOn = async (
    at: number,
    windows: readonly Read[]
  ): Promise<readonly Read[]> => {
    const part = envelope(
      await world.askWeb({ max_bytes: 1000, offset: at, url })
    );
    assert.ok(
      Buffer.byteLength(part.body) <= 1000,
      `${Buffer.byteLength(part.body)} bytes`
    );
    assert.ok(!part.body.includes("\uFFFD"), "no character cut in two");
    const next = part.next_offset ?? null;
    assert.equal(part.bytes_truncated, next !== null);
    assert.ok(next === null || next > at, `${next} after ${at}`);
    assert.ok(windows.length < 20);
    return next === null
      ? [...windows, part]
      : await readOn(next, [...windows, part]);
  };
  const windows = await readOn(0, []);
  assert.ok(windows.length > 3);
  const read = windows.map((part) => part.body).join("");
  // Every character once, in order: the same text as one answer gives, heading and all.
  assert.equal(read, whole.body);
  // A window past the end is empty, and the end.
  const past = envelope(
    await world.askWeb({ max_bytes: 1000, offset: 99_999, url })
  );
  assert.equal(past.body, "");
  assert.equal(past.next_offset, null);
});

test("with offset, a text that fits comes whole in one window, its last short line included", async (t) => {
  const world = await makeDoorWorld(t, {
    fetch: () =>
      Effect.succeed(
        page(`${"x".repeat(1000)}\nBye.`, { contentType: "text/plain" })
      ),
  });
  const read = envelope(
    await world.askWeb({ offset: 0, url: "https://example.org/short" })
  );
  assert.ok(read.body.endsWith("Bye."), read.body.slice(-20));
  assert.equal(read.next_offset, null);
  assert.equal(read.bytes_truncated, false);
});

test("a payload as web forwards it, nulls and all, is read", async (t) => {
  const world = await makeDoorWorld(t, { fetch: article });
  const read = envelope(
    await world.askWeb({
      content_filter: null,
      excluded_tags: null,
      follow_redirects: null,
      headers: { "accept-language": "de" },
      include_links: null,
      include_media: null,
      response_format: null,
      target_elements: null,
      url: "https://example.org/a",
    })
  );
  assert.match(read.body, /word0/u);
});

test("what web serves itself is passed back without fetching anything", async (t) => {
  const world = await makeDoorWorld(t, { fetch: article });
  const answers = await Promise.all(
    [
      { format: "html" as const },
      { content_filter: { type: "bm25" } },
      { target_elements: ["main"] },
      { excluded_tags: ["nav"] },
      { include_links: true },
      { include_media: true },
    ].map(
      async (asked) =>
        await world.askWeb({ url: "https://example.org/a", ...asked })
    )
  );
  for (const answer of answers) {
    passed(answer);
  }
  assert.deepEqual(world.calls.fetched, []);
});

test("a link the reader cannot read is answered with why, for web to set beside its plain fetch", async (t) => {
  const world = await makeDoorWorld(t, {
    fetch: () => Effect.succeed(page(html(prose(300)), { status: 404 })),
    render: (url) =>
      Effect.succeed({ html: html(prose(300)), status: 404, url }),
  });
  failedWith(
    await world.askWeb({ url: "https://example.org/gone" }),
    "not_found"
  );
  // A read that ran out of time is not web's "still reading".
  const slow = await makeDoorWorld(t, {
    fetch: () =>
      Effect.fail(
        new Trouble({ message: "the site took too long", reason: "timeout" })
      ),
  });
  failedWith(
    await slow.askWeb({ url: "https://example.org/slow" }),
    "timed_out"
  );
});

test("a failure says its reason in fixed words, never what a tool or site answered", async (t) => {
  const world = await makeDoorWorld(t, {
    fetch: () =>
      Effect.fail(
        new Trouble({
          message:
            "ERROR: [generic] unable to extract: token=abc123 in a tool's own words",
          reason: "failed",
        })
      ),
  });
  const answer = await world.askWeb({ url: "https://example.org/broken" });
  failedWith(answer, "failed");
  assert.ok(answer._tag === "Success" && "message" in answer.success);
  assert.equal(answer.success.message, "The read failed.");
});

test("reader counts against max_bytes: the answer's body and reader fit it, and long warnings give way", async (t) => {
  const world = await makeDoorWorld(t, { fetch: article });
  const url = "https://example.org/a";
  const sizes = [400, 2000];
  const answers = await Promise.all(
    sizes.map(
      async (max_bytes) => await world.askWeb({ max_bytes, offset: 0, url })
    )
  );
  for (const [at, answer] of answers.entries()) {
    const read = envelope(answer);
    const used =
      Buffer.byteLength(read.body) +
      Buffer.byteLength(JSON.stringify(read.reader ?? {}));
    assert.ok(used <= (sizes[at] ?? 0), `${used} > ${sizes[at]}`);
    assert.ok(read.next_offset !== null, "the text goes on");
  }
  // A reader too large for a small answer is left out rather than cut into the body.
  const tiny = envelope(await world.askWeb({ max_bytes: 40, offset: 0, url }));
  assert.equal(tiny.reader, undefined);
});

test("a reader account with long warnings gives them up to fit, and the heading keeps them", async (t) => {
  const world = await makeDoorWorld(t, {
    fetch: thinPage,
    render: (url) =>
      Effect.succeed({
        html: html("<p>Only a few words here.</p>"),
        status: 200,
        url,
      }),
  });
  const read = envelope(
    await world.askWeb({
      max_bytes: 600,
      offset: 0,
      url: "https://example.org/thin",
    })
  );
  assert.deepEqual(read.reader?.warnings, []);
  assert.match(read.body, /> Only \d+ words were found/u);
  const used =
    Buffer.byteLength(read.body) +
    Buffer.byteLength(JSON.stringify(read.reader ?? {}));
  assert.ok(used <= 600, `${used}`);
});

test("a small max_bytes without offset answers at once, within it", async (t) => {
  const world = await makeDoorWorld(t, { fetch: article });
  const url = "https://example.org/a";
  const sizes = [12, 60, 240];
  const answers = await Promise.all(
    sizes.map(async (max_bytes) => await world.askWeb({ max_bytes, url }))
  );
  for (const [at, answer] of answers.entries()) {
    const read = envelope(answer);
    assert.equal(read.bytes_truncated, true);
    assert.ok(read.body.length > 0);
    const used =
      Buffer.byteLength(read.body) +
      (read.reader === undefined
        ? 0
        : Buffer.byteLength(JSON.stringify(read.reader)));
    assert.ok(used <= (sizes[at] ?? 0), `${used} > ${sizes[at]}`);
  }
});

test("a video the media worker is missing for says to ask reader::status, not its own words", async (t) => {
  const world = await makeDoorWorld(t, {
    media: () =>
      Effect.fail(
        new MediaFailed({
          message:
            "container exited 125: Error: crun: something about /dev/fuse",
          reason: "unavailable",
          steps: [],
          subject: "",
        })
      ),
  });
  const read = envelope(await world.askWeb({ url: VIDEO }));
  assert.match(read.body, /reader::status/u);
  assert.doesNotMatch(read.body, /crun|fuse|exited/u);
});

test("a lone surrogate in a page's words or site name is sent well formed, so web takes the answer", async (t) => {
  // The browser hands its page over as text, so a lone surrogate reaches the reader as it is.
  const broken = html(
    `${prose(300)}<p>half \uD83D a pair</p>`,
    '<meta property="og:site_name" content="Site \uDE00 half">'
  );
  const world = await makeDoorWorld(t, {
    fetch: thinPage,
    render: (url) => Effect.succeed({ html: broken, status: 200, url }),
  });
  const read = envelope(await world.askWeb({ url: "https://example.org/a" }));
  assert.ok(read.body.isWellFormed());
  assert.equal(read.reader?.site?.isWellFormed(), true);
  assert.match(read.reader?.site ?? "", /\uFFFD/u);
});

test("an answer says what the read was under reader", async (t) => {
  const world = await makeDoorWorld(t, { fetch: article });
  const read = envelope(await world.askWeb({ url: "https://example.org/a" }));
  assert.equal(read.reader?.kind, "page");
  assert.equal(read.reader?.complete, true);
  assert.equal(read.reader?.paywalled, false);
  assert.deepEqual(read.reader?.warnings, []);
  assert.equal(read.reader?.site, "example.org");
  // Not known: left out of the JSON web gets.
  assert.equal(read.reader?.author, undefined);
  assert.ok(!JSON.stringify(read.reader).includes('"author"'));
});

test("fresh tries a remembered failure again once it is old enough", async (t) => {
  const world = await makeDoorWorld(t, {
    fetch: () => Effect.succeed({ status: 404 }),
    settings: { retryFailedSeconds: 0 },
  });
  const url = "https://example.org/gone";
  failedWith(await world.askWeb({ url }), "not_found");
  // Remembered: asked again, it is answered without a new attempt.
  failedWith(await world.askWeb({ url }), "not_found");
  assert.equal(world.calls.fetched.length, 1);
  failedWith(await world.askWeb({ fresh: true, url }), "not_found");
  assert.equal(world.calls.fetched.length, 2);
});

test("a read longer than the caller's time is a timeout that says to call again, and the next call gets the text", async (t) => {
  const held = Effect.runSync(Deferred.make<null>());
  const world = await makeDoorWorld(t, {
    fetch: () => Deferred.await(held).pipe(Effect.as(page(html(prose(300))))),
  });
  const first = await world.askWeb({
    timeout_ms: 1000,
    url: "https://example.org/slow",
  });
  assert.ok(first._tag === "Success" && "error" in first.success);
  assert.equal(first.success.error, "timeout");
  assert.match(
    first.success.message,
    /Call web::fetch again with the same url/u
  );
  Effect.runSync(Deferred.succeed(held, null));
  // The read goes on after the first call; the next call joins it rather than starting another.
  const read = envelope(
    await world.askWeb({ url: "https://example.org/slow" })
  );
  assert.match(read.body, /word0/u);
  assert.equal(world.calls.fetched.length, 1);
});

test("web's still-reading message identifies the same read as a joining caller", async (t) => {
  const world = await makeDoorWorld(t, { fetch: () => Effect.never });
  // Allow the inner wait to answer working before the outer call hits its deadline.
  const first = await world.askWeb({
    timeout_ms: 3000,
    url: "https://example.org/slow",
  });
  assert.ok(first._tag === "Success" && "error" in first.success);
  assert.equal(first.success.error, "timeout");
  const joined = await world.ask({
    link: "https://example.org/slow",
    wait_seconds: 0,
  });
  assert.ok(joined._tag === "Success" && joined.success.status === "working");
  // web passes on only the first 256 characters of the message.
  const message = first.success.message.slice(0, 256);
  assert.ok(message.includes(joined.success.id));
  assert.match(message, /reader::on-read-finished/u);
  assert.match(message, /Call web::fetch again with the same url/u);
});

test("nothing the page says goes into the wide events, the call's own among them", async (t) => {
  const world = await makeDoorWorld(t, { fetch: article });
  envelope(await world.askWeb({ url: "https://example.org/a" }));
  const call = world.calls.events.find(
    (event) => event.action === "reader::web::fetch"
  );
  assert.partialDeepStrictEqual(call, { door: { outcome: "read" } });
  const events = JSON.stringify(world.calls.events);
  assert.doesNotMatch(events, /word0/u);
  assert.doesNotMatch(events, /A page/u);
});

test("the wait leaves time for the answer to travel back", () => {
  assert.equal(waitSecondsFor(30_000), 27);
  assert.equal(waitSecondsFor(2000), 1);
  assert.equal(waitSecondsFor(500), 0.5);
});

test("only web hands links to the door: another caller is passed back", async (t) => {
  const world = await makeDoorWorld(t, { callerName: "agent", fetch: article });
  passed(await world.askWeb({ url: "https://example.org/a" }));
  assert.deepEqual(world.calls.fetched, []);
});

test("a request whose caller the engine does not name is passed back", async (t) => {
  const world = await makeDoorWorld(t, { fetch: article });
  assert.deepEqual(
    await world.askDoorUnnamed({
      max_bytes: 262_144,
      timeout_ms: 30_000,
      url: "https://example.org/a",
    }),
    { pass: true }
  );
  assert.deepEqual(world.calls.fetched, []);
});

test("a reader whose host may open private addresses reads nothing through the door", async (t) => {
  const world = await makeDoorWorld(t, {
    fetch: article,
    host: { allowPrivateAddresses: true },
  });
  passed(await world.askWeb({ url: "https://example.org/a" }));
  assert.deepEqual(world.calls.fetched, []);
});

test("through the door the media worker is asked to be as strict as the reader", async (t) => {
  const world = await makeDoorWorld(t, {
    media: () => Effect.succeed(transcribed()),
  });
  envelope(await world.askWeb({ url: VIDEO }));
  assert.equal(world.calls.media.length, 1);
  assert.equal(world.calls.mediaStrict, 1);
});

// check-public: allow-next-line a documentation address (TEST-NET-3), standing for any public site
const SOMEWHERE = "http://203.0.113.7";
// check-public: allow-next-line a loopback address, every machine's own
const LOOPBACK = "http://127.0.0.1/admin";

test("a link that redirects to this host is not read through the door", async (t) => {
  const world = await makeDoorWorld(t, {
    fetch: () => Effect.succeed(redirect(LOOPBACK)),
  });
  failedWith(await world.askWeb({ url: `${SOMEWHERE}/go` }), "blocked_address");
  assert.deepEqual(world.calls.fetched, [`${SOMEWHERE}/go`]);
});
