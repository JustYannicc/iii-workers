// reader::status: what the reader can read on this engine right now, and why not where it
// cannot. Each kind of link leans on another worker; this asks them.
import { Effect, Result, Schema } from "effect";
import { call, defineFunction, EvlogLogger, implement } from "iii-effect";
import { status as mediaStatus } from "media/contracts";

import { status } from "./contracts.ts";
import { Host } from "./host.ts";
import { webFetch } from "./upstream-contracts.ts";

export const listFunctions = defineFunction({
  description: "The functions on the engine.",
  id: "engine::functions::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    functions: Schema.Array(Schema.Struct({ function_id: Schema.String })),
  }),
});
const chromiumStatus = defineFunction({
  description: "Whether the browser worker has a Chromium to run.",
  id: "browser::chromium::status",
  input: Schema.Struct({}),
  output: Schema.Struct({ found: Schema.Boolean }),
});

/** What web does with a link to this host's own addresses, as far as it could be asked. */
type Loopback = "refused" | "fetched" | "unknown";

export const statusLive = implement(status, () =>
  Effect.gen(function* statusHandler() {
    const log = yield* EvlogLogger;
    const asked = yield* call(listFunctions, {}).pipe(
      Effect.map(
        (answer) => new Set(answer.functions.map((each) => each.function_id))
      ),
      Effect.result
    );
    const listed = Result.isSuccess(asked) ? asked.success : new Set<string>();
    const worker = (reads: string, name: string, functionId: string) => {
      // Not being able to ask is not the same as the worker not being there.
      if (Result.isFailure(asked)) {
        return {
          note: `the engine's function list could not be read (${asked.failure.code}), so whether the ${name} worker is there is not known`,
          ready: false,
          reads,
        };
      }
      return {
        note: listed.has(functionId)
          ? `through the ${name} worker (${functionId})`
          : `the ${name} worker is not on this engine: add it (iii call compose::add worker=${name})`,
        ready: listed.has(functionId),
        reads,
      };
    };
    const listedWeb = worker("web pages and text files", "web", "web::fetch");
    // web must refuse this host's own addresses, or a link an agent gives reaches the engine's
    // own ports through it. Port 0 is asked: web refuses it before it dials, or nothing answers.
    const loopback = listedWeb.ready
      ? yield* call(webFetch, {
          follow_redirects: false,
          max_bytes: 1,
          response_format: "base64",
          timeout_ms: 2000,
          url: "http://127.0.0.1:0/",
        }).pipe(
          Effect.map((answer): Loopback =>
            !answer.ok && answer.error === "blocked_host"
              ? "refused"
              : "fetched"
          ),
          Effect.orElseSucceed((): Loopback => "unknown")
        )
      : "unknown";
    const loopbackNote: Record<Loopback, string | null> = {
      fetched:
        "web fetches this host's own addresses (stock web's allow_loopback is on, its default): set it to false in web's settings, or a link reaches the engine's own ports through the reader",
      refused: null,
      unknown:
        "web::fetch could not be asked whether it refuses this host's own addresses (allow_loopback)",
    };
    const note = listedWeb.ready ? loopbackNote[loopback] : null;
    const web =
      note === null ? listedWeb : { ...listedWeb, note, ready: false };
    const browser = worker(
      "pages that need a browser",
      "browser",
      "browser::dynamic-fetch"
    );
    const chromium = browser.ready
      ? yield* call(chromiumStatus, {}).pipe(
          Effect.map((answer) => answer.found),
          Effect.catch(() => Effect.succeed(false))
        )
      : false;
    // Video and audio need the media worker, and in it what puts their words together: asking
    // the site, captions, and speech. Downloads are not the reader's business.
    const mediaWorker = worker(
      "video and audio (captions, or speech put into words)",
      "media",
      "media::transcript"
    );
    // A reader that refuses private addresses asks the media worker for strict transcripts.
    const strict = !(yield* Host).allowPrivateAddresses;
    const media = mediaWorker.ready
      ? yield* call(mediaStatus, {}).pipe(
          Effect.map(({ abilities }) => {
            const site = abilities.find((each) => each.ability === "site");
            const speech = abilities.find((each) => each.ability === "speech");
            const held = abilities.find((each) => each.ability === "strict");
            if (site?.ready !== true) {
              return {
                note: `the media worker cannot reach sites: ${site?.note ?? "it does not say"}`,
                ready: false,
              };
            }
            if (strict && held?.ready === false) {
              return {
                note: `the media worker starts no strict transcript: its container is ${held.note}`,
                ready: false,
              };
            }
            // Without speech, videos that have captions are still read.
            return {
              note:
                speech?.ready === true
                  ? "through the media worker (media::transcript)"
                  : `through the media worker, captions only: ${speech?.note ?? "speech is not ready"}`,
              ready: true,
            };
          }),
          Effect.catch((error) =>
            Effect.succeed({
              note: `media::status did not answer (${error.message})`,
              ready: false,
            })
          )
        )
      : {
          note: Result.isFailure(asked)
            ? mediaWorker.note
            : "the media worker is not on this engine: add it (iii call compose::add worker=media)",
          ready: false,
        };
    // A file is fetched by the web worker before it is converted: when web is not ready, that is why.
    const throughWeb = (entry: {
      readonly note: string;
      readonly ready: boolean;
      readonly reads: string;
    }) => (web.ready ? entry : { ...entry, note: web.note, ready: false });
    const abilities = [
      web,
      throughWeb(
        browser.ready && !chromium
          ? {
              note: "the browser worker has no Chromium yet: call browser::chromium::install",
              ready: false,
              reads: browser.reads,
            }
          : browser
      ),
      throughWeb(worker("PDFs", "pdf", "pdf::to-markdown")),
      throughWeb(
        worker("office files and e-books", "document", "document::to-markdown")
      ),
      {
        // The media worker asks every link's redirects through web::fetch.
        note: media.ready && !web.ready ? web.note : media.note,
        ready: media.ready && web.ready,
        reads: "video and audio (captions, or speech put into words)",
      },
      {
        note: web.ready
          ? "through FxTwitter's public API, fetched by the web worker"
          : web.note,
        ready: web.ready,
        reads: "posts on X",
      },
    ];
    log.set({
      reader: {
        not_ready: abilities
          .filter((each) => !each.ready)
          .map((each) => each.reads),
      },
    });
    return { abilities };
  })
);
