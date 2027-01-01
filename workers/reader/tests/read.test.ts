// What callers of reader::read rely on, with stand-ins for the workers and tools behind it.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

import { Deferred, Effect } from "effect";
import type { WideEvent } from "evlog";
import { CallFailed } from "iii-effect";
import { MediaFailed } from "media/contracts";
import { test } from "vitest";

import { ReadFailed } from "../src/contracts.ts";
import { readingId } from "../src/link.ts";
import { onLogs } from "../src/redact.ts";
import { overSize } from "../src/store.ts";
import { Trouble } from "../src/trouble.ts";
import {
  html,
  makeWorld,
  mediaFailed,
  page,
  prose,
  redirect,
  transcribed,
} from "./harness.ts";

type Answer = Awaited<ReturnType<Awaited<ReturnType<typeof makeWorld>>["ask"]>>;

const done = (answer: Answer) => {
  assert.equal(
    answer._tag,
    "Success",
    answer._tag === "Failure" ? JSON.stringify(answer.failure) : ""
  );
  assert.ok(answer._tag === "Success" && answer.success.status === "done");
  return answer.success;
};

const failure = (answer: Answer) => {
  assert.ok(answer._tag === "Failure" && answer.failure instanceof ReadFailed);
  return answer.failure;
};

const VIDEO = "https://www.youtube.com/watch?v=jNQXAC9IVRw";
// check-public: allow-next-line a link shortener's address, which the test follows
const SHORT = "https://bit.ly/3abc";
// Addresses as numbers, so that no name is looked up in a test. Nothing is sent anywhere: the
// sites are stand-ins in this process.
// check-public: allow-next-line a documentation address (TEST-NET-3), standing for any public site
const SOMEWHERE = "http://203.0.113.7";
// check-public: allow-next-line the first number of the carrier-grade NAT range, standing for a tailnet
const TAILNET = "http://100.64.0.0/secret";
// check-public: allow-next-line the first number of a private range, standing for a local network
const PRIVATE = "http://10.0.0.0/";

/**
 * Wait for something to have happened, by looking for it: never by pausing for a time that is
 * assumed to be enough. Gives up after a bound no working machine reaches.
 */
const until = async <T>(
  look: () => T | undefined,
  what: string,
  deadline = Date.now() + 60_000
): Promise<T> => {
  const found = look();
  if (found !== undefined) {
    return found;
  }
  assert.ok(Date.now() < deadline, `waited a minute for ${what}`);
  await delay(5);
  return await until(look, what, deadline);
};

interface Calls {
  readonly events: readonly WideEvent[];
  readonly fetched: readonly string[];
}

/** The read has got as far as asking the site. */
const reachedTheSite = async (calls: Calls) =>
  await until(
    () => (calls.fetched.length > 0 ? true : undefined),
    "the read to ask the site"
  );

/** The session of a read, once it has come out: sessions are written in the background. */
const sessionEvent = async (calls: Calls) =>
  await until(
    () => calls.events.find((each) => each.action === "reading"),
    "the read's session to come out"
  );

// How long a call waits for its read where the test is about the text: far longer than any
// read against stand-ins takes, so a slow machine still gets the text and not `working`.
const WAIT = 300;

const article = () => Effect.succeed(page(html(prose(300))));

test("a page comes back as text with its title and source", async (t) => {
  const world = await makeWorld(t, { fetch: article });
  const answer = done(await world.ask({ link: "https://example.org/a" }));
  assert.equal(answer.kind, "page");
  assert.equal(answer.title, "A page");
  assert.equal(answer.url, "https://example.org/a");
  assert.equal(answer.cached, false);
  assert.equal(answer.complete, true);
  assert.deepEqual(answer.warnings, []);
  assert.match(answer.text, /word0 word1/u);
  assert.deepEqual(
    answer.steps.map((step) => [step.step, step.ok]),
    [["web::fetch", true]]
  );
  assert.equal(world.calls.render, 0);
});

test("a finished read is kept: after a restart it is answered without reading again", async (t) => {
  const first = await makeWorld(t, { fetch: article });
  const original = done(await first.ask({ link: "https://example.org/a" }));
  assert.notEqual(original.id, readingId(original.link));
  assert.equal(first.kept.size, 1);
  // A new world with the same disk: nothing in memory, nothing to fetch.
  const second = await makeWorld(t, { kept: first.kept });
  const answer = done(await second.ask({ link: "https://example.org/a#x" }));
  assert.equal(answer.id, original.id);
  assert.equal(answer.cached, true);
  assert.deepEqual(second.calls.fetched, []);
  // Past its keep time it is read again.
  const third = await makeWorld(t, {
    fetch: article,
    kept: first.kept,
    settings: { keepPageHours: 0 },
  });
  const next = done(await third.ask({ link: "https://example.org/a" }));
  assert.equal(next.cached, false);
  assert.notEqual(next.id, original.id);
});

test("the read's own wide event carries its steps; the call's carries what was asked", async (t) => {
  const world = await makeWorld(t, { fetch: article });
  done(await world.ask({ link: "https://example.org/a" }));
  const event = world.calls.events.find(
    (each) => each.action === "reader.read"
  );
  assert.ok(event !== undefined, "the read emitted an event of its own");
  assert.equal(event.outcome, "success");
  assert.partialDeepStrictEqual(event.reader, {
    steps: [{ ok: true, step: "web::fetch" }],
    way: "web",
  });
});

test("two callers at once for a new link share one read", async (t) => {
  const held = Effect.runSync(Deferred.make<null>());
  const world = await makeWorld(t, {
    fetch: () => Deferred.await(held).pipe(Effect.as(page(html(prose(300))))),
  });
  const both = Promise.all([
    world.ask({ link: "https://example.org/a", wait_seconds: WAIT }),
    world.ask({ link: "https://example.org/a", wait_seconds: WAIT }),
  ]);
  // The site answers only once a read is waiting on it: both calls are then past the lookup of
  // the kept read, where two reads could have started.
  await reachedTheSite(world.calls);
  Effect.runSync(Deferred.succeed(held, null));
  const [one, two] = await both;
  assert.equal(done(one).text, done(two).text);
  assert.equal(world.calls.fetched.length, 1);
});

test("a page a plain request cannot read is opened in the browser", async (t) => {
  const world = await makeWorld(t, {
    fetch: () => Effect.succeed(page(html("<p>Loading</p>"))),
    render: (url) =>
      Effect.succeed({ html: html(prose(300)), status: 200, url }),
  });
  const answer = done(await world.ask({ link: "https://example.org/app" }));
  assert.match(answer.text, /word299/u);
  assert.deepEqual(answer.notes, ["Read in a browser."]);
  assert.equal(answer.complete, true);
  assert.equal(world.calls.render, 1);
});

const short = () => Effect.succeed(page(html("<p>Only a few words here.</p>")));

/** A head that alone is more than the browser worker hands over of a page. */
const LONG_HEAD = `<style>${"x".repeat(90_000)}</style>`;

test("a long page comes back whole from the browser, and one past its 64 KB says it was cut", async (t) => {
  const opened = async (drawn: string, fetched = html("<p>Loading</p>")) => {
    const world = await makeWorld(t, {
      fetch: () => Effect.succeed(page(fetched)),
      render: (url) => Effect.succeed({ html: drawn, status: 200, url }),
    });
    const answer = await world.ask({ link: "https://example.org/app" });
    return { answer, kept: world.kept.size };
  };
  // About 44 KB: it fits, as long as nothing else is asked for beside the HTML.
  const long = await opened(html(prose(5000)));
  const whole = done(long.answer);
  assert.match(whole.text, /word4999/u);
  assert.equal(whole.complete, true);
  assert.deepEqual(whole.warnings, []);

  const longer = await opened(html(prose(10_000)));
  const partial = done(longer.answer);
  assert.match(partial.text, /word3000/u);
  assert.doesNotMatch(partial.text, /word9999|truncated|css_selector/u);
  assert.equal(partial.complete, false);
  assert.match(partial.warnings.join(" "), /cut off at the 64 KB/u);
  assert.equal(longer.kept, 0);

  // The head alone fills it: the few words of the plain request are not the whole page.
  const beheaded = await opened(html(prose(300), LONG_HEAD));
  const headOnly = done(beheaded.answer);
  assert.equal(headOnly.complete, false);
  assert.equal(headOnly.warnings.length, 1);
  assert.match(
    headOnly.warnings.join(" "),
    /words came from a plain request, and the browser handed over only the first 64 KB/u
  );
  const nothing = await opened(html(prose(300), LONG_HEAD), html("", "", ""));
  assert.equal(failure(nothing.answer).reason, "too_large");
});

test("a short page counts as cut only when every look the browser got at it was cut", async (t) => {
  const few = html(prose(20));
  const cut = html(prose(300), LONG_HEAD);
  const check = "<p>Verifying you are human.</p>";
  const botCheck = html(check, "", "Just a moment...");
  const longBotCheck = html(check, LONG_HEAD, "Just a moment...");
  const read = async (plain: string, stealthy?: string) => {
    const world = await makeWorld(t, {
      fetch: () => Effect.succeed(page(few)),
      render: (url, stealth) =>
        Effect.succeed({
          html: stealth ? (stealthy ?? "") : plain,
          status: 200,
          url,
        }),
      settings: { stealth: stealthy !== undefined },
    });
    const answer = done(await world.ask({ link: "https://example.org/few" }));
    assert.equal(world.calls.render, stealthy === undefined ? 1 : 2);
    assert.equal(world.kept.size, answer.complete ? 1 : 0);
    assert.equal(answer.warnings.length, 1);
    assert.match(
      answer.warnings.join(" "),
      answer.complete ? /may be this short/u : /only the first 64 KB/u
    );
    return answer.complete;
  };
  assert.equal(await read(cut, cut), false);
  // A bot check on the second try says nothing about the page the first one saw cut.
  assert.equal(await read(cut, botCheck), false);
  // A whole look settles it, with the words of the plain request or with more.
  assert.equal(await read(few, cut), true);
  assert.equal(await read(html(prose(40)), cut), true);
  assert.equal(await read(cut, few), true);
  // A long page in front of the page is not the page.
  assert.equal(await read(longBotCheck), true);
});

test("a short page says so; when the browser failed it is not complete and not kept", async (t) => {
  const quiet = await makeWorld(t, {
    fetch: short,
    render: (url) =>
      Effect.succeed({
        html: html("<p>Only a few words here.</p>"),
        status: 200,
        url,
      }),
  });
  const whole = done(await quiet.ask({ link: "https://example.org/thin" }));
  assert.equal(whole.complete, true);
  assert.match(whole.warnings.join(" "), /Only \d+ words were found/u);
  assert.equal(quiet.kept.size, 1);

  const broken = await makeWorld(t, {
    fetch: short,
    render: () =>
      Effect.fail(
        new Trouble({ message: "the browser timed out", reason: "timeout" })
      ),
  });
  const partial = done(await broken.ask({ link: "https://example.org/thin" }));
  assert.equal(partial.complete, false);
  assert.match(partial.warnings.join(" "), /likely not the whole page/u);
  // The browser's own words stay on the read's wide event.
  assert.doesNotMatch(partial.warnings.join(" "), /timed out/u);
  assert.equal(broken.kept.size, 0);
});

test("an error page is a failure by what the site answered, never an article", async (t) => {
  const reasonFor = async (status: number) => {
    const world = await makeWorld(t, {
      fetch: () => Effect.succeed(page(html(prose(300)), { status })),
      render: (url) => Effect.succeed({ html: html(prose(300)), status, url }),
    });
    const answer = failure(await world.ask({ link: "https://example.org/a" }));
    assert.equal(world.kept.size, 0);
    return answer.reason;
  };
  assert.equal(await reasonFor(403), "refused");
  assert.equal(await reasonFor(429), "refused");
  assert.equal(await reasonFor(404), "not_found");
  assert.equal(await reasonFor(502), "failed");
});

test("a bot check is refused; an article about cookies or GDPR is an article", async (t) => {
  const check = html("<p>Verifying you are human.</p>", "", "Just a moment...");
  const walled = await makeWorld(t, {
    fetch: () => Effect.succeed(page(check)),
    render: (url) => Effect.succeed({ html: check, status: 200, url }),
  });
  const wall = failure(await walled.ask({ link: "https://example.org/a" }));
  assert.equal(wall.reason, "refused");
  assert.match(wall.message, /bot check/u);
  assert.deepEqual(
    wall.steps.map((step) => step.step),
    ["web::fetch", "browser::dynamic-fetch"]
  );

  const real = await makeWorld(t, {
    fetch: () =>
      Effect.succeed(
        page(html(prose(300), "", "Cookie consent and captchas explained"))
      ),
  });
  const answer = done(
    await real.ask({ link: "https://example.org/gdpr/consent-fines" })
  );
  assert.equal(answer.kind, "page");
});

test("a sign-in page is refused: a password field at a sign-in address, or a sign-in host and title", async (t) => {
  const form = html(
    '<form><label>Email <input type="email"></label><label>Password <input type="PASSWORD" name="p"></label></form>',
    "",
    "Welcome back"
  );
  const signIn = await makeWorld(t, {
    fetch: (url) =>
      Effect.succeed(
        url === "https://example.org/a"
          ? redirect("https://example.org/users/sign_in?next=/a")
          : page(form)
      ),
    render: () =>
      Effect.succeed({
        html: form,
        status: 200,
        url: "https://example.org/users/sign_in?next=/a",
      }),
  });
  const refused = failure(await signIn.ask({ link: "https://example.org/a" }));
  assert.equal(refused.reason, "refused");
  assert.match(refused.message, /sign-in page/u);

  // Drawn by script, so no field yet: a sign-in host and its title say it.
  const drawn = html("<div id='app'></div>", "", "Sign in to your account");
  const hosted = await makeWorld(t, {
    fetch: (url) =>
      Effect.succeed(
        url.endsWith("/a")
          ? redirect("https://login.example.org/authorize")
          : page(drawn)
      ),
    render: () =>
      Effect.succeed({
        html: drawn,
        status: 200,
        url: "https://login.example.org/authorize",
      }),
  });
  const sent = failure(await hosted.ask({ link: "https://example.org/a" }));
  assert.equal(sent.reason, "refused");
  assert.match(sent.message, /sign-in page/u);
});

test("a short page about signing in, or beside the site's own password box, is read", async (t) => {
  const readable = async (link: string, body: string, title: string) => {
    const world = await makeWorld(t, {
      fetch: () => Effect.succeed(page(html(body, "", title))),
      render: (url) =>
        Effect.succeed({ html: html(body, "", title), status: 200, url }),
    });
    return done(await world.ask({ link })).kind;
  };
  // A forum thread titled for logging in, under a header login box.
  assert.equal(
    await readable(
      "https://forum.example.org/t/cant-log-in-after-the-update/123",
      '<p>Since the update I cannot log in.</p><aside><input type="password"></aside>',
      "Can't log in after the update"
    ),
    "page"
  );
  // A short help page at a sign-in path, with no field.
  assert.equal(
    await readable(
      "https://example.org/help/sign-in",
      "<p>Use the email you signed up with.</p>",
      "Sign in help"
    ),
    "page"
  );
  // A short brief that mentions passwords, at an address about authentication.
  assert.equal(
    await readable(
      "https://example.org/docs/auth",
      "<p>Email and password, or a passkey.</p>",
      "Authentication"
    ),
    "page"
  );
});

test("what is not a link is refused without anything being fetched", async (t) => {
  const world = await makeWorld(t, { fetch: article });
  assert.equal(
    failure(await world.ask({ link: "read this for me" })).reason,
    "not_a_link"
  );
  assert.deepEqual(world.calls.fetched, []);
});

test("an address on the reader's host is refused: given, or reached by a redirect", async (t) => {
  const guarded = { host: { allowPrivateAddresses: false } };
  const direct = await makeWorld(t, { ...guarded, fetch: article });
  assert.equal(
    failure(await direct.ask({ link: "http://127.0.0.1:3113/" })).reason,
    "blocked_address"
  );
  assert.deepEqual(direct.calls.fetched, []);

  // A public address (an IP, so nothing is looked up) that redirects into a tailnet.
  const hop = await makeWorld(t, {
    ...guarded,
    fetch: (url) =>
      url.startsWith(SOMEWHERE) ? Effect.succeed(redirect(TAILNET)) : article(),
  });
  const blocked = failure(await hop.ask({ link: `${SOMEWHERE}/r` }));
  assert.equal(blocked.reason, "blocked_address");
  // The redirect was answered, and its target never asked.
  assert.deepEqual(hop.calls.fetched, [`${SOMEWHERE}/r`]);

  const browser = await makeWorld(t, {
    ...guarded,
    fetch: () => Effect.succeed(page(html("<p>Loading</p>"))),
    render: () =>
      Effect.succeed({
        html: html(prose(300)),
        status: 200,
        url: PRIVATE,
      }),
  });
  assert.equal(
    failure(await browser.ask({ link: `${SOMEWHERE}/app` })).reason,
    "blocked_address"
  );
});

test("redirects are followed, and the answer names where the text came from", async (t) => {
  const world = await makeWorld(t, {
    fetch: (url) =>
      url === "https://example.org/old"
        ? Effect.succeed(redirect("/new"))
        : article(),
  });
  const answer = done(await world.ask({ link: "https://example.org/old" }));
  assert.equal(answer.url, "https://example.org/new");
  assert.equal(answer.link, "https://example.org/old");
});

test("a short link is followed by asking only the shortener, then read as what it leads to", async (t) => {
  const world = await makeWorld(t, {
    fetch: (url) =>
      url === SHORT ? Effect.succeed(redirect(VIDEO)) : article(),
    media: () => Effect.succeed(transcribed()),
  });
  const answer = done(await world.ask({ link: SHORT }));
  assert.equal(answer.kind, "video");
  assert.equal(answer.site, "YouTube");
  assert.deepEqual(world.calls.fetched, [SHORT]);
  // The media worker is given the video's own address, not the short link.
  assert.deepEqual(world.calls.media, [VIDEO]);
});

const pdf = (truncated: boolean) =>
  page("%PDF-1.5 ...", { contentType: "application/pdf", truncated });

test("a PDF is read through the pdf worker; one cut off by the download limit is too_large", async (t) => {
  const world = await makeWorld(t, { fetch: () => Effect.succeed(pdf(false)) });
  const answer = done(
    await world.ask({ link: "https://example.org/paper.pdf" })
  );
  assert.equal(answer.kind, "pdf");
  assert.equal(answer.title, "A paper");
  assert.deepEqual(answer.notes, ["2 pages."]);

  const big = await makeWorld(t, { fetch: () => Effect.succeed(pdf(true)) });
  assert.equal(
    failure(await big.ask({ link: "https://example.org/paper.pdf" })).reason,
    "too_large"
  );
});

test("a long text comes in parts, each from the same read", async (t) => {
  const whole = `line one\n${"x".repeat(700)}\nline three`;
  const world = await makeWorld(t, {
    fetch: () => Effect.succeed(page(whole, { contentType: "text/plain" })),
  });
  const first = done(
    await world.ask({ link: "https://example.org/notes.txt", max_chars: 500 })
  );
  assert.equal(first.kind, "text");
  assert.equal(first.text.length, 500);
  assert.equal(first.total_chars, whole.length);
  assert.equal(first.next_offset, 500);
  const rest = done(
    await world.ask({
      link: "https://example.org/notes.txt",
      max_chars: 500,
      offset: first.next_offset ?? 0,
    })
  );
  assert.equal(rest.next_offset, null);
  assert.equal(first.text + rest.text, whole);
  assert.equal(world.calls.fetched.length, 1);
});

test("a YouTube video is read through the media worker, with times when asked", async (t) => {
  const world = await makeWorld(t, {
    media: () => Effect.succeed(transcribed()),
  });
  const answer = done(await world.ask({ link: VIDEO, timestamps: true }));
  assert.equal(answer.kind, "video");
  assert.equal(answer.title, "Me at the zoo");
  assert.equal(answer.author, "jawed");
  assert.equal(answer.site, "YouTube");
  assert.equal(answer.duration_seconds, 19);
  assert.equal(answer.text, "[0:01] here we are");
  assert.deepEqual(answer.notes, [
    "The transcript is the captions written for it (en).",
  ]);
  assert.deepEqual(answer.warnings, []);
  // The media worker's steps are among the read's own.
  assert.ok(answer.steps.some((each) => each.step === "media: yt-dlp details"));
  // The same video under another spelling of its link, without times: it is not asked again.
  const plain = done(
    await world.ask({ link: "https://www.youtube.com/watch?v=jNQXAC9IVRw" })
  );
  assert.equal(plain.text, "here we are");
  assert.equal(world.calls.media.length, 1);
  assert.deepEqual(world.calls.fetched, []);
});

test("words made from speech carry the media worker's warning", async (t) => {
  const world = await makeWorld(t, {
    media: () =>
      Effect.succeed(
        transcribed({
          model: "small",
          notes: [],
          source: "speech",
          track: null,
          warnings: [
            'It has no captions. The transcript was made from the audio by the Whisper "small" speech model: names and rare words may be wrong.',
          ],
        })
      ),
  });
  const answer = done(await world.ask({ link: VIDEO }));
  assert.equal(answer.text, "here we are");
  assert.match(answer.warnings.join(" "), /no captions.*Whisper "small"/u);
});

test("while the media worker works, the read shows its stage; then the text comes", async (t) => {
  // The media worker answers working until the test lets it finish.
  const held = Effect.runSync(Deferred.make<null>());
  const world = await makeWorld(t, {
    media: () =>
      Deferred.isDone(held).pipe(
        Effect.map((finished) =>
          finished
            ? transcribed()
            : {
                elapsed_seconds: 1,
                expected_seconds: 40,
                hint: "",
                id: "media-job",
                stage: "putting 3:00 of sound into words",
                status: "working" as const,
                steps: [],
              }
        )
      ),
  });
  // The read takes the media worker's stage once it has asked it; ask until it shows.
  const showsStage = async (deadline: number): Promise<void> => {
    const answer = await world.ask({ link: VIDEO, wait_seconds: 0 });
    assert.ok(answer._tag === "Success" && answer.success.status === "working");
    if (answer.success.stage === "putting 3:00 of sound into words") {
      return;
    }
    assert.ok(Date.now() < deadline, "waited a minute for the media stage");
    await delay(5);
    await showsStage(deadline);
  };
  await showsStage(Date.now() + 60_000);
  Effect.runSync(Deferred.succeed(held, null));
  const answer = done(await world.ask({ link: VIDEO }));
  assert.equal(answer.text, "here we are");
});

test("a video that cannot be read fails with the media worker's reason and words", async (t) => {
  const refused = await makeWorld(t, {
    media: () =>
      Effect.fail(
        mediaFailed("refused", "Sign in to confirm you're not a bot")
      ),
  });
  const bot = failure(await refused.ask({ link: VIDEO }));
  assert.equal(bot.reason, "refused");
  assert.match(bot.message, /not a bot/u);

  const long = await makeWorld(t, {
    media: () =>
      Effect.fail(
        mediaFailed(
          "too_large",
          '"Me at the zoo", jawed, 8:20:00: It is 8:20:00 long and has no captions.'
        )
      ),
  });
  const tooLong = failure(await long.ask({ link: VIDEO }));
  assert.equal(tooLong.reason, "too_large");
  assert.match(tooLong.message, /"Me at the zoo", jawed, 8:20:00/u);

  // Captions only, speech switched off in the media worker: nothing to read, in the reader's words.
  const captionless = await makeWorld(t, {
    media: () => Effect.fail(mediaFailed("no_captions", "It has no captions.")),
  });
  assert.equal(
    failure(await captionless.ask({ link: VIDEO })).reason,
    "no_text"
  );
});

test("without the media worker, video fails as unavailable and pages still read", async (t) => {
  const world = await makeWorld(t, { fetch: article });
  const video = failure(await world.ask({ link: VIDEO }));
  assert.equal(video.reason, "unavailable");
  assert.match(video.message, /media worker is not on this engine/u);
  assert.equal(
    done(await world.ask({ link: "https://example.org/a" })).kind,
    "page"
  );
});

test("a transcript kept from before keeps no tool's words in its caption warning", async (t) => {
  const world = await makeWorld(t, {
    media: () =>
      Effect.succeed(
        transcribed({
          warnings: [
            'It lists captions, and they could not be fetched (The captions could not be fetched: ERROR: HTTP Error 429). The transcript was made from the audio by the Whisper "base" speech model: names and rare words may be wrong.',
          ],
        })
      ),
  });
  const answer = done(await world.ask({ link: VIDEO }));
  const said = answer.warnings.join(" ");
  assert.match(
    said,
    /It lists captions, and they could not be fetched\. The transcript/u
  );
  assert.doesNotMatch(said, /ERROR|429/u);
});

test("a page whose video the media worker cannot read says so in the reader's words, not the worker's", async (t) => {
  const video = `<meta property="og:type" content="video.other">`;
  const clip = await makeWorld(t, {
    fetch: () => Effect.succeed(page(html("<p>Watch.</p>", video))),
    media: () =>
      Effect.fail(
        new MediaFailed({
          message: "yt-dlp: ERROR: HTTP Error 429 for a private address",
          reason: "failed",
          steps: [],
          subject: "",
        })
      ),
    render: (url) =>
      Effect.succeed({ html: html("<p>Watch.</p>", video), status: 200, url }),
  });
  const answer = done(await clip.ask({ link: "https://example.org/clip" }));
  const said = answer.warnings.join(" ");
  assert.match(said, /the media worker could not read it/u);
  assert.doesNotMatch(said, /yt-dlp|429/u);
});

test("a page says its recording was not read when only the browser found one, and says nothing without one", async (t) => {
  const audio = `<meta property="og:audio" content="https://example.org/a.mp3">`;
  const drawn = await makeWorld(t, {
    fetch: () => Effect.succeed(page(html("<p>Loading</p>"))),
    render: (url) =>
      Effect.succeed({ html: html(prose(300), audio), status: 200, url }),
  });
  const notes = done(await drawn.ask({ link: "https://example.org/show" }));
  assert.equal(notes.kind, "page");
  assert.match(notes.warnings.join(" "), /the recording was not read/u);

  const plain = await makeWorld(t, {
    fetch: () => Effect.succeed(page(html(prose(300)))),
  });
  const answer = done(await plain.ask({ link: "https://example.org/plain" }));
  assert.deepEqual(answer.warnings, []);
});

test("a page that is only a video gives the video's words; an article with a video stays an article", async (t) => {
  const video = `<meta property="og:type" content="video.other">`;
  const clip = await makeWorld(t, {
    fetch: () => Effect.succeed(page(html("<p>Watch.</p>", video))),
    media: () => Effect.succeed(transcribed()),
    render: (url) =>
      Effect.succeed({ html: html("<p>Watch.</p>", video), status: 200, url }),
  });
  assert.equal(
    done(await clip.ask({ link: "https://example.org/clip" })).kind,
    "video"
  );

  const story = await makeWorld(t, {
    fetch: () => Effect.succeed(page(html(prose(300), video))),
    media: () => Effect.succeed(transcribed()),
  });
  const answer = done(await story.ask({ link: "https://example.org/story" }));
  assert.equal(answer.kind, "page");
  assert.deepEqual(story.calls.media, []);
  // Its text is whole, and it says that nobody listened to the recording beside it.
  assert.equal(answer.complete, true);
  assert.match(answer.warnings.join(" "), /the recording was not read/u);

  // A bot check that carries a video tag is still a refusal, not a media failure.
  const check = html(
    "<p>Verifying you are human.</p>",
    video,
    "Just a moment..."
  );
  const walled = await makeWorld(t, {
    fetch: () => Effect.succeed(page(check)),
    media: () =>
      Effect.fail(
        mediaFailed("not_media", "Unsupported URL: https://example.org/x")
      ),
    render: (url) => Effect.succeed({ html: check, status: 200, url }),
  });
  assert.equal(
    failure(await walled.ask({ link: "https://example.org/x" })).reason,
    "refused"
  );
});

test("a read that takes longer than the caller waits answers working, and is joined", async (t) => {
  // The site answers only when the test lets it, so the read is under way for as long as the
  // test says: no call here depends on how fast anything runs.
  const held = Effect.runSync(Deferred.make<null>());
  const world = await makeWorld(t, {
    fetch: () => Deferred.await(held).pipe(Effect.as(page(html(prose(300))))),
  });
  const poll = async (fresh: boolean) => {
    const answer = await world.ask({
      fresh,
      link: "https://example.org/slow",
      wait_seconds: 0,
    });
    assert.ok(answer._tag === "Success" && answer.success.status === "working");
    return answer.success;
  };
  const first = await poll(false);
  await reachedTheSite(world.calls);
  // A caller that polls with `fresh` must not restart the read it waits for.
  const second = await poll(true);
  assert.equal(second.id, first.id);
  assert.equal(second.stage, "fetching the link");
  const third = await poll(false);
  assert.equal(third.id, first.id);
  Effect.runSync(Deferred.succeed(held, null));
  // One session for the read: each call that waited on it is counted, and it says how the read
  // ended. Its coming out is also how the test knows the read has ended.
  const event = await sessionEvent(world.calls);
  assert.partialDeepStrictEqual(event, {
    reader: {
      calls: 3,
      link: onLogs("https://example.org/slow"),
      outcome: "success",
    },
    session: { end: "closed" },
  });
  const text = done(
    await world.ask({ fresh: true, link: "https://example.org/slow" })
  );
  assert.equal(text.id, first.id);
  assert.match(text.text, /word0/u);
  // Four calls, one read.
  assert.equal(world.calls.fetched.length, 1);
});

test("a link goes on wide events as its host and a hash, never its path or query", async (t) => {
  const world = await makeWorld(t, { fetch: article });
  done(
    await world.ask({ link: "https://example.org/private/doc?token=secret" })
  );
  const events = JSON.stringify(world.calls.events);
  assert.doesNotMatch(events, /secret|private\/doc/u);
  assert.match(events, /example\.org #[0-9a-f]{12}/u);
});

test("a read cut by the worker stopping ends its session as stopped", async (t) => {
  // A site that never answers: only the stop ends this read.
  const world = await makeWorld(t, { fetch: () => Effect.never });
  const first = await world.ask({
    link: "https://example.org/never",
    wait_seconds: 0,
  });
  assert.ok(first._tag === "Success" && first.success.status === "working");
  // The stop has to find the read under way, not one that has yet to start.
  await reachedTheSite(world.calls);
  await world.stop();
  const event = await sessionEvent(world.calls);
  assert.partialDeepStrictEqual(event, {
    reader: { calls: 1, outcome: "stopped" },
    session: { end: "closed" },
  });
});

const down = () =>
  Effect.fail(new Trouble({ message: "no route to host", reason: "failed" }));

test("a failed read is answered to those who ask again; fresh tries again once it is old enough", async (t) => {
  // By default a failure younger than retryFailedSeconds (30) is answered as it is, fresh or not.
  const looping = await makeWorld(t, { fetch: down, render: down });
  failure(await looping.ask({ link: "https://example.org/down" }));
  failure(await looping.ask({ link: "https://example.org/down" }));
  failure(await looping.ask({ fresh: true, link: "https://example.org/down" }));
  failure(await looping.ask({ fresh: true, link: "https://example.org/down" }));
  assert.equal(looping.calls.fetched.length, 1);
  // Once it is that old (here at once), fresh tries again.
  const world = await makeWorld(t, {
    fetch: down,
    render: down,
    settings: { retryFailedSeconds: 0 },
  });
  failure(await world.ask({ link: "https://example.org/down" }));
  failure(await world.ask({ link: "https://example.org/down" }));
  assert.equal(world.calls.fetched.length, 1);
  failure(await world.ask({ fresh: true, link: "https://example.org/down" }));
  assert.equal(world.calls.fetched.length, 2);
});

test("fresh reaches the media worker once; later asks join its job", async (t) => {
  let asks = 0;
  const world = await makeWorld(t, {
    media: () => {
      asks += 1;
      return Effect.succeed(
        asks === 1
          ? {
              elapsed_seconds: 0,
              expected_seconds: null,
              hint: "",
              id: "media-job",
              stage: "asking the site about it",
              status: "working" as const,
              steps: [],
            }
          : transcribed()
      );
    },
  });
  done(await world.ask({ fresh: true, link: VIDEO }));
  assert.equal(world.calls.media.length, 2);
  assert.equal(world.calls.mediaFresh, 1);
});

test("a media worker that times out or restarts is asked again, not given up on", async (t) => {
  let failed = 0;
  const world = await makeWorld(t, {
    intercept: (asked, proceed) => {
      if (asked.functionId === "media::transcript" && failed < 2) {
        failed += 1;
        return Effect.fail(
          new CallFailed({
            code: failed === 1 ? "TIMEOUT" : "invocation_stopped",
            functionId: asked.functionId,
            message: "stand-in",
          })
        );
      }
      return proceed;
    },
    media: () => Effect.succeed(transcribed()),
  });
  const answer = done(await world.ask({ link: VIDEO }));
  assert.equal(answer.text, "here we are");
  assert.equal(failed, 2);
});

/** The media worker on a container network not held to the internet. */
const cannot = () =>
  Effect.fail(
    mediaFailed(
      "unavailable",
      "A strict transcript starts no job here: its network is Podman's default"
    )
  );

test("a video or audio the media worker cannot read here fails unavailable, also when found by its content", async (t) => {
  const audio = await makeWorld(t, {
    fetch: () => Effect.succeed(page("ID3", { contentType: "audio/mpeg" })),
    media: cannot,
  });
  assert.equal(
    failure(await audio.ask({ link: "https://example.org/episode?id=5" }))
      .reason,
    "unavailable"
  );
  const empty = html("", `<meta property="og:type" content="video.other">`, "");
  const clip = await makeWorld(t, {
    fetch: () => Effect.succeed(page(empty)),
    media: cannot,
    render: (url) => Effect.succeed({ html: empty, status: 200, url }),
  });
  assert.equal(
    failure(await clip.ask({ link: "https://example.org/clip" })).reason,
    "unavailable"
  );
  // The same page, with more in its head than the browser hands over.
  const cut = await makeWorld(t, {
    fetch: () => Effect.succeed(page(empty)),
    media: cannot,
    render: (url) =>
      Effect.succeed({ html: html("", LONG_HEAD, ""), status: 200, url }),
  });
  assert.equal(
    failure(await cut.ask({ link: "https://example.org/clip" })).reason,
    "unavailable"
  );
});

/** A kept read's file as the store knows it, for the size bound. */
const filed = (readAt: string, bytes: number) => ({
  aged: { kind: "page" as const, readAt },
  bytes,
});

test("past keepMostMb the oldest kept reads go first", () => {
  const files = new Map([
    ["new.json", filed("2026-12-03T00:00:00Z", 40)],
    ["old.json", filed("2026-12-01T00:00:00Z", 40)],
    ["mid.json", filed("2026-12-02T00:00:00Z", 40)],
  ]);
  assert.deepEqual(overSize(files, 120), []);
  assert.deepEqual(overSize(files, 100), ["old.json"]);
  assert.deepEqual(overSize(files, 40), ["old.json", "mid.json"]);
});
