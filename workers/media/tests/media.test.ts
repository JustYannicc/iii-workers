import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

import { Deferred, Effect, Layer, Result } from "effect";
import { call, implement, serve, testLayer } from "iii-effect";
import { test } from "vitest";
import type { TestContext } from "vitest";

import {
  captions,
  details,
  download,
  MediaFailed,
  status,
  transcript,
} from "../src/contracts.ts";
import { defaultRouteOf, notHeld } from "../src/network.ts";
import { follow, redirectsLive, webHead } from "../src/redirects.ts";
import {
  asksDetails,
  DETAILS,
  HELD,
  makeWorld,
  ran,
  WHISPER,
  withCaptions,
} from "./harness.ts";

const VIDEO = "https://www.youtube.com/watch?v=jNQXAC9IVRw";

type Answer<A> = Result.Result<A, unknown>;

const isDone = <A extends { readonly status: string }>(
  value: A
): value is Extract<A, { readonly status: "done" }> => value.status === "done";

/** The answer of a finished job; fails the test otherwise. */
const done = <A extends { readonly status: string }>(answer: Answer<A>) => {
  assert.ok(Result.isSuccess(answer), JSON.stringify(answer));
  const value = answer.success;
  assert.ok(isDone(value), JSON.stringify(value));
  return value;
};

const failure = (answer: Answer<unknown>) => {
  assert.ok(Result.isFailure(answer), JSON.stringify(answer));
  const { failure: failed } = answer;
  assert.ok(failed instanceof MediaFailed, String(failed));
  return failed;
};

/** Wait for something to have happened, by looking for it: never by pausing for a set time. */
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

test("a YouTube video's transcript is its written captions; asking again does nothing again", async (t) => {
  const world = await makeWorld(t, { program: withCaptions });
  const answer = done(await world.ask(call(transcript, { link: VIDEO })));
  assert.equal(answer.source, "captions");
  assert.deepEqual(answer.segments, [
    { end: 5, start: 1, text: "here we are" },
  ]);
  assert.deepEqual(answer.track, { code: "en", origin: "written" });
  assert.equal(answer.details?.title, "Me at the zoo");
  assert.equal(answer.details?.site, "YouTube");
  assert.equal(answer.details?.duration_seconds, 19);
  assert.equal(answer.cached, false);
  // Another spelling of the same video: kept, nothing runs again.
  const again = done(
    await world.ask(call(transcript, { link: "https://youtu.be/jNQXAC9IVRw" }))
  );
  assert.equal(again.cached, true);
  assert.equal(world.calls.sessions, 1);
  // The job told its stages and its end.
  assert.deepEqual(
    world.calls.announced.map((each) => each.status).at(-1),
    "done"
  );
  assert.ok(
    world.calls.announced.some((each) => each.stage === "fetching the captions")
  );
});

test("captions and details are their own functions, and need no speech", async (t) => {
  const world = await makeWorld(t, { program: withCaptions });
  const said = done(await world.ask(call(captions, { link: VIDEO })));
  assert.equal(said.segments[0]?.text, "here we are");
  const what = done(await world.ask(call(details, { link: VIDEO })));
  assert.equal(what.details.author, "jawed");
  assert.deepEqual(what.details.captions, { automatic: [], written: ["en"] });
  assert.equal(
    world.calls.programs.some((line) => line.startsWith("whisper-cli")),
    false
  );

  const silent = await makeWorld(t, {
    program: (program, args) =>
      asksDetails(program, args)
        ? ran(JSON.stringify({ ...DETAILS, subtitles: {} }))
        : ran(),
  });
  const none = failure(await silent.ask(call(captions, { link: VIDEO })));
  assert.equal(none.reason, "no_captions");
  assert.match(
    none.message,
    /"Me at the zoo", jawed, 0:19: it has no captions/u
  );
});

const speaking = (program: string, args: readonly string[]) => {
  if (asksDetails(program, args)) {
    return ran(JSON.stringify({ ...DETAILS, subtitles: {} }));
  }
  if (program === "ffprobe") {
    return ran("19.0\n");
  }
  return program === "cat" ? ran(WHISPER) : ran();
};

test("without captions the audio is put into words, and the answer warns so", async (t) => {
  const world = await makeWorld(t, { program: speaking });
  const answer = done(await world.ask(call(transcript, { link: VIDEO })));
  assert.equal(answer.source, "speech");
  assert.equal(answer.model, "small");
  assert.equal(answer.segments[0]?.text, "here we are");
  assert.match(answer.warnings.join(" "), /no captions.*Whisper "small"/u);
  assert.ok(
    world.calls.programs.some((line) => line.startsWith("whisper-cli"))
  );

  // Speech switched off: no captions is the answer.
  const off = await makeWorld(t, {
    program: speaking,
    settings: { speech: false },
  });
  assert.equal(
    failure(await off.ask(call(transcript, { link: VIDEO }))).reason,
    "no_captions"
  );
});

test("a video that cannot be had fails with the site's words, or with what it is", async (t) => {
  const refused = await makeWorld(t, {
    program: () => ran("", false, "Sign in to confirm you're not a bot"),
  });
  const bot = failure(await refused.ask(call(transcript, { link: VIDEO })));
  assert.equal(bot.reason, "refused");
  assert.match(bot.message, /not a bot/u);

  const long = await makeWorld(t, {
    program: (program, args) =>
      asksDetails(program, args)
        ? ran(JSON.stringify({ ...DETAILS, duration: 30_000, subtitles: {} }))
        : ran(),
  });
  const tooLong = failure(await long.ask(call(transcript, { link: VIDEO })));
  assert.equal(tooLong.reason, "too_large");
  assert.match(tooLong.message, /"Me at the zoo", jawed, 8:20:00/u);

  // A link yt-dlp knows no media at: not_media, so a caller can read it as a page instead.
  const page = await makeWorld(t, {
    program: () => ran("", false, "Unsupported URL: https://example.org/x"),
  });
  const notMedia = failure(
    await page.ask(call(transcript, { link: "https://example.org/x" }))
  );
  assert.equal(notMedia.reason, "not_media");

  const notLink = failure(await page.ask(call(details, { link: "zoo" })));
  assert.equal(notLink.reason, "not_a_link");
  assert.equal(page.calls.sessions, 1);
});

test("a job that takes longer than the caller waits answers working, and is joined", async (t) => {
  // yt-dlp answers only when the test lets it: no call here depends on how fast anything runs.
  const held = Effect.runSync(Deferred.make<null>());
  const world = await makeWorld(t, {
    program: (program, args) =>
      asksDetails(program, args)
        ? Deferred.await(held).pipe(Effect.as(withCaptions(program, args)))
        : withCaptions(program, args),
  });
  const poll = async () => {
    const answer = await world.ask(
      call(transcript, { link: VIDEO, wait_seconds: 0 })
    );
    assert.ok(answer._tag === "Success" && answer.success.status === "working");
    return answer.success;
  };
  const first = await poll();
  await until(
    () => (world.calls.programs.length > 0 ? true : undefined),
    "the job to ask yt-dlp"
  );
  const second = await poll();
  assert.equal(second.id, first.id);
  assert.equal(second.stage, "asking the site about it");
  Effect.runSync(Deferred.succeed(held, null));
  const text = done(await world.ask(call(transcript, { link: VIDEO })));
  assert.equal(text.segments.length, 1);
  assert.equal(world.calls.sessions, 1);
});

/** The container, as far as a download goes: yt-dlp names the file it finished, if any. */
const downloading =
  (finished: string | null, found: object = DETAILS) =>
  (program: string, args: readonly string[]) => {
    if (asksDetails(program, args)) {
      return ran(JSON.stringify(found));
    }
    if (program === "yt-dlp") {
      return ran(finished === null ? "" : `${finished}\n`);
    }
    if (program === "sh" && (args[1] ?? "").includes("stat -c")) {
      return ran("2048\n");
    }
    return ran();
  };

test("a download lands in storage, and is answered again while it is there", async (t) => {
  const world = await makeWorld(t, {
    program: downloading("/work/download.mp4"),
  });
  const got = done(
    await world.ask(
      call(download, { link: VIDEO, max_height: 720, what: "video" })
    )
  );
  assert.equal(got.content_type, "video/mp4");
  assert.equal(got.bytes, 2048);
  assert.equal(got.name, "Me at the zoo.mp4");
  assert.equal(got.file.bucket, "media");
  assert.match(got.file.key, /^downloads\/[0-9a-f]{20}\/Me at the zoo\.mp4$/u);
  assert.equal(world.stored?.has(`${got.file.bucket}/${got.file.key}`), true);
  // The height asked for reaches yt-dlp.
  assert.ok(world.calls.programs.some((line) => line.includes("res:720")));
  assert.deepEqual(world.calls.copies, ["out /work/download.mp4"]);

  const again = done(
    await world.ask(
      call(download, { link: VIDEO, max_height: 720, what: "video" })
    )
  );
  assert.equal(again.cached, true);
  // Deleted from storage: downloaded again.
  world.stored?.clear();
  const anew = done(
    await world.ask(
      call(download, { link: VIDEO, max_height: 720, what: "video" })
    )
  );
  assert.equal(anew.cached, false);
  assert.equal(world.calls.sessions, 2);
});

test("a stored file is put into words; a missing one is not_found", async (t) => {
  const stored = new Map([["media/notes/call.m4a", Buffer.from("sound")]]);
  const world = await makeWorld(t, {
    program: (program) => {
      if (program === "ffprobe") {
        return ran("19.0\n");
      }
      return program === "cat" ? ran(WHISPER) : ran();
    },
    stored,
  });
  const file = { bucket: "media", key: "notes/call.m4a" };
  const answer = done(await world.ask(call(transcript, { file })));
  assert.equal(answer.source, "speech");
  assert.equal(answer.details, null);
  assert.equal(answer.segments[0]?.text, "here we are");
  assert.deepEqual(world.calls.copies, ["in /work/audio.input"]);
  // Nothing is asked of a site.
  assert.equal(
    world.calls.programs.some((line) => line.includes("yt-dlp")),
    false
  );
  const missing = failure(
    await world.ask(
      call(transcript, { file: { bucket: "media", key: "notes/gone.m4a" } })
    )
  );
  assert.equal(missing.reason, "not_found");
});

test("status says what is missing: the image, or the storage worker", async (t) => {
  const ready = await makeWorld(t);
  const all = await ready.ask(call(status, {}));
  assert.ok(all._tag === "Success");
  assert.ok(all.success.abilities.every((each) => each.ready));

  const bare = await makeWorld(t, {
    stored: null,
    tools: { note: "The image is not built", ready: false },
  });
  const none = await bare.ask(call(status, {}));
  assert.ok(none._tag === "Success");
  assert.deepEqual(
    none.success.abilities.map((each) => [each.ability, each.ready]),
    [
      ["site", false],
      ["speech", false],
      ["strict", false],
      ["files", false],
    ]
  );
  assert.match(
    none.success.abilities.find((each) => each.ability === "site")?.note ?? "",
    /not built/u
  );
});

test("a download that left only a part, or a link, is not handed out", async (t) => {
  // The video part was over the limit: yt-dlp kept the audio part and named no finished file.
  const part = await makeWorld(t, { program: downloading(null) });
  const skipped = failure(
    await part.ask(call(download, { link: VIDEO, what: "video" }))
  );
  assert.equal(skipped.reason, "too_large");
  const partName = await makeWorld(t, {
    program: downloading("/work/download.f140.m4a"),
  });
  assert.equal(
    failure(await partName.ask(call(download, { link: VIDEO, what: "video" })))
      .reason,
    "too_large"
  );
  assert.equal(partName.stored?.size, 0);

  const linked = await makeWorld(t, {
    copiedOut: "link",
    program: downloading("/work/download.mp4"),
  });
  const refused = failure(
    await linked.ask(call(download, { link: VIDEO, what: "video" }))
  );
  assert.equal(refused.reason, "failed");
  assert.equal(linked.stored?.size, 0);
});

test("a title of emoji is cut by characters for the file name", async (t) => {
  const world = await makeWorld(t, {
    program: downloading("/work/download.mp4", {
      ...DETAILS,
      title: "🎥".repeat(130),
    }),
  });
  const got = done(
    await world.ask(call(download, { link: VIDEO, what: "video" }))
  );
  assert.equal(got.name, `${"🎥".repeat(120)}.mp4`);
  assert.equal(got.name.isWellFormed(), true);
});

test("the speech model is told a language only when it knows it", async (t) => {
  const asked = async (language: string) => {
    const world = await makeWorld(t, { program: speaking });
    done(await world.ask(call(transcript, { language, link: VIDEO })));
    return world.calls.programs.find((line) => line.startsWith("whisper-cli"));
  };
  assert.match((await asked("pt-BR")) ?? "", / -l pt /u);
  assert.match((await asked("sco")) ?? "", / -l auto /u);
  // The site's own tag is not passed on: the model finds the language out.
  const world = await makeWorld(t, {
    program: (program, args) =>
      asksDetails(program, args)
        ? ran(JSON.stringify({ ...DETAILS, language: "und", subtitles: {} }))
        : speaking(program, args),
  });
  done(await world.ask(call(transcript, { link: VIDEO })));
  assert.ok(
    world.calls.programs.some(
      (line) => line.startsWith("whisper-cli") && line.includes(" -l auto ")
    )
  );
});

test("a transcript takes a link or a file in an allowed bucket, one of them", async (t) => {
  const world = await makeWorld(t, { program: withCaptions });
  const both = failure(
    await world.ask(
      call(transcript, { file: { bucket: "media", key: "a.m4a" }, link: VIDEO })
    )
  );
  assert.equal(both.reason, "not_a_link");
  assert.equal(
    failure(await world.ask(call(transcript, {}))).reason,
    "not_a_link"
  );
  const elsewhere = failure(
    await world.ask(
      call(transcript, { file: { bucket: "private", key: "call.m4a" } })
    )
  );
  assert.equal(elsewhere.reason, "refused");
  assert.equal(world.calls.sessions, 0);
});

// check-public: allow-next-line a documentation address (TEST-NET-3), standing for any public site
const SOMEWHERE = "http://203.0.113.7";
// check-public: allow-next-line a loopback address, every machine's own
const LOOPBACK_VIDEO = "http://127.0.0.1/video.mp4";

test("a link that redirects to this host or a private network is refused before any container starts", async (t) => {
  const world = await makeWorld(t, {
    allowPrivateAddresses: false,
    program: withCaptions,
    redirects: { [`${SOMEWHERE}/v`]: LOOPBACK_VIDEO },
  });
  const blocked = failure(
    await world.ask(call(details, { link: `${SOMEWHERE}/v` }))
  );
  assert.equal(blocked.reason, "blocked_address");
  assert.equal(world.calls.sessions, 0);
});

// The same guard holds for the functions that fetch the file itself, not only for details: should
// one of them ever stop going through the worker's own check, these fail.
test("a download or a transcript whose link redirects to this host is refused before any container starts", async (t) => {
  const world = await makeWorld(t, {
    allowPrivateAddresses: false,
    program: withCaptions,
    redirects: { [`${SOMEWHERE}/v`]: LOOPBACK_VIDEO },
  });
  const fetched = failure(
    await world.ask(call(download, { link: `${SOMEWHERE}/v`, what: "video" }))
  );
  assert.equal(fetched.reason, "blocked_address");
  const heard = failure(
    await world.ask(call(transcript, { link: `${SOMEWHERE}/v` }))
  );
  assert.equal(heard.reason, "blocked_address");
  assert.equal(world.calls.sessions, 0);
});

test("strict refuses a redirect to this host even where the host allows private addresses", async (t) => {
  const world = await makeWorld(t, {
    allowPrivateAddresses: true,
    program: withCaptions,
    redirects: { [`${SOMEWHERE}/v`]: LOOPBACK_VIDEO },
  });
  const blocked = failure(
    await world.ask(call(transcript, { link: `${SOMEWHERE}/v`, strict: true }))
  );
  assert.equal(blocked.reason, "blocked_address");
  assert.equal(world.calls.sessions, 0);
});

test("a link to this host or a private network is refused before any container starts", async (t) => {
  const world = await makeWorld(t, {
    allowPrivateAddresses: false,
    program: withCaptions,
  });
  const blocked = failure(
    // check-public: allow-next-line a loopback address, every machine's own
    await world.ask(call(details, { link: "http://127.0.0.1/video.mp4" }))
  );
  assert.equal(blocked.reason, "blocked_address");
  assert.equal(world.calls.sessions, 0);
});

test("strict starts no job on a container network not held to the internet, though HEAD finds no redirect", async (t) => {
  // HEAD answers 200 where GET, which yt-dlp sends from the container, would redirect to this
  // host: the worker's check cannot see that, so only the container's network can stop it.
  const loose = await makeWorld(t, {
    containerArgs: [],
    program: withCaptions,
  });
  const refused = failure(
    await loose.ask(call(transcript, { link: `${SOMEWHERE}/v`, strict: true }))
  );
  assert.equal(refused.reason, "unavailable");
  assert.match(refused.message, /MEDIA_CONTAINER_ARGS/u);
  const file = failure(
    await loose.ask(
      call(transcript, {
        file: { bucket: "media", key: "a.m4a" },
        strict: true,
      })
    )
  );
  assert.equal(file.reason, "unavailable");
  assert.equal(loose.calls.sessions, 0);
  const held = await makeWorld(t, { program: withCaptions });
  await held.ask(call(transcript, { link: `${SOMEWHERE}/v`, strict: true }));
  assert.equal(held.calls.sessions, 1);
});

const pasta = (options: string) => [`--network=pasta:${options}`];

const ETH0 = { known: true, name: "eth0" } as const;

test("a container network is held to the internet only when it says so", () => {
  const held = [
    ["--network=none"],
    HELD,
    [...HELD, "--no-hosts", "--dns=1.1.1.1", "--http-proxy=false"],
    pasta(
      "--outbound-if4,eth0,--outbound-if6,eth0,--map-guest-addr,none,-T,none"
    ),
    pasta(
      "-4,--no-map-gw,--map-guest-addr,none,--map-host-loopback,none,--outbound-if4,eth0"
    ),
  ];
  for (const args of held) {
    assert.equal(notHeld(args, ETH0), null, args.join(" "));
  }
  const ok = "--ipv4-only,--map-guest-addr,none,--outbound-if4,eth0";
  const loose = [
    [],
    ["--network=host"],
    ["--network=bridge"],
    ["--network=none", "--network=host"],
    ["--network=host", "--label", "--network=none"],
    ["--label", "--network=none"],
    ["-e", "--network=none"],
    ["--annotation", "--network", "none"],
    ["--network", "none"],
    [...HELD, "--add-host=engine:host-gateway"],
    pasta("--ipv4-only,--map-guest-addr,none"),
    pasta("--outbound-if4,eth0,--map-guest-addr,none"),
    pasta("--ipv4-only,--outbound-if4,eth0"),
    pasta(`${ok},--map-gw`),
    pasta(`${ok},--map-host-loopback,gateway`),
    pasta(`${ok},--map-host-loopback=gateway`),
    pasta(`${ok},--map-host-l,gateway`),
    pasta(`${ok},-T,auto`),
    pasta(`${ok},--tcp-ns=8080`),
    pasta(`${ok},-a,somewhere`),
    pasta("--ipv4-only,--map-guest-addr,none,--outbound-if4,tailscale0"),
    pasta("--ipv4-only,--map-guest-addr,none,--outbound-if4,lo"),
    pasta("--ipv4-only,--map-guest-addr,none,--outbound-if4,eth1"),
  ];
  for (const args of loose) {
    assert.notEqual(notHeld(args, ETH0), null, args.join(" "));
  }
  // A host with a route table but no default route, and a proxy podman would hand over.
  assert.notEqual(notHeld(HELD, { known: true, name: null }), null);
  // Without a route table (not Linux, or podman elsewhere) only no network at all is held.
  assert.notEqual(notHeld(HELD), null);
  assert.equal(notHeld(["--network=none"]), null);
  assert.notEqual(notHeld(HELD, ETH0, true), null);
  assert.equal(notHeld([...HELD, "--http-proxy=false"], ETH0, true), null);
  assert.equal(notHeld(["--network=none"], ETH0, true), null);
});

test("the default route's interface is read from Linux's route table", () => {
  const table = [
    "Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT",
    "tailscale0\t0000FE64\t00000000\t0001\t0\t0\t0\t00FFFFFF\t0\t0\t0",
    "eth0\t00000000\t0101A8C0\t0003\t0\t0\t100\t00000000\t0\t0\t0",
  ].join("\n");
  assert.equal(defaultRouteOf(table), "eth0");
  assert.equal(defaultRouteOf(""), null);
});

test("every hop is a HEAD request through web::fetch: the worker opens no connection to a link itself", async () => {
  const asked: (typeof webHead.input.Type)[] = [];
  const web = serve(
    implement(webHead, (input) =>
      Effect.sync(() => {
        asked.push(input);
        return input.url.endsWith("/v")
          ? { headers: { location: "/watch" }, ok: true, status: 302 }
          : { headers: {}, ok: true, status: 200 };
      })
    )
  ).pipe(Layer.provideMerge(testLayer()));
  const at = await Effect.runPromise(
    follow(new URL(`${SOMEWHERE}/v`), false).pipe(
      Effect.provide(redirectsLive.pipe(Layer.provideMerge(web)))
    )
  );
  assert.equal(at.href, `${SOMEWHERE}/watch`);
  assert.deepEqual(
    asked.map(({ follow_redirects, method, url }) => [
      method,
      follow_redirects,
      url,
    ]),
    [
      ["HEAD", false, `${SOMEWHERE}/v`],
      ["HEAD", false, `${SOMEWHERE}/watch`],
    ]
  );
});

test("a hop web refuses is refused, not handed to the tools", async () => {
  const web = serve(
    implement(webHead, () =>
      Effect.succeed({ error: "blocked_host", ok: false })
    )
  ).pipe(Layer.provideMerge(testLayer()));
  const refused = await Effect.runPromise(
    Effect.result(
      follow(new URL(`${SOMEWHERE}/v`), false).pipe(
        Effect.provide(redirectsLive.pipe(Layer.provideMerge(web)))
      )
    )
  );
  assert.ok(Result.isFailure(refused));
  assert.equal(refused.failure.reason, "blocked_address");
});

/** The site ability of media::status, on an engine whose web does this with loopback. */
const siteWith = async (t: TestContext, web: "fetches" | "absent") => {
  const world = await makeWorld(t, { web });
  const answer = await world.ask(call(status, {}));
  assert.ok(answer._tag === "Success");
  return answer.success.abilities.find((each) => each.ability === "site");
};

test("status says the media tools cannot reach sites when web is missing or fetches this host", async (t) => {
  const open = await siteWith(t, "fetches");
  assert.equal(open?.ready, false);
  assert.match(open?.note ?? "", /allow_loopback/u);
  const missing = await siteWith(t, "absent");
  assert.equal(missing?.ready, false);
  assert.match(missing?.note ?? "", /web::fetch/u);
});

test("the tools get the link as given once its redirects are checked, not where a HEAD led", async (t) => {
  const world = await makeWorld(t, {
    program: withCaptions,
    redirects: { [`${SOMEWHERE}/v`]: `${SOMEWHERE}/consent` },
  });
  await world.ask(call(details, { link: `${SOMEWHERE}/v` }));
  assert.ok(
    world.calls.programs.some((each) => each.includes(`${SOMEWHERE}/v`)),
    world.calls.programs.join("\n")
  );
  assert.ok(
    !world.calls.programs.some((each) => each.includes("/consent")),
    world.calls.programs.join("\n")
  );
});
