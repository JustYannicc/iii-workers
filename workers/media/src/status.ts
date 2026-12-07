// media::status: what the worker can do on this engine right now, and why not where it cannot.
// Everything that touches a site needs the container and its image; downloads and stored files
// also need iii's storage worker and the bucket.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { onJob, status } from "./contracts.ts";
import { settings } from "./settings.ts";
import { Storage } from "./storage.ts";
import { Tools } from "./tools.ts";

export const statusLive = implement(status, () =>
  Effect.gen(function* statusHandler() {
    const log = yield* EvlogLogger;
    const tools = yield* Tools;
    const storage = yield* Storage;
    const current = yield* settings.get;
    const container = yield* tools.check;
    const stored = yield* storage.check(current.bucket);
    // Files need both: say each one that is missing.
    const missing = [container, stored].filter((each) => !each.ready);
    const both = {
      note:
        missing.length === 0
          ? stored.note
          : missing.map((each) => each.note).join("; "),
      ready: missing.length === 0,
    };
    const abilities = [
      {
        ...container,
        ability: "site" as const,
        does: "details of video and audio links, and their captions (media::details, media::captions)",
      },
      {
        ...container,
        note: current.speech
          ? container.note
          : "switched off (setting speech): media::transcript gives captions only",
        ability: "speech" as const,
        does: "speech put into words when there are no captions (media::transcript)",
        ready: container.ready && current.speech,
      },
      {
        ...both,
        ability: "files" as const,
        does: "downloads into storage (media::download), and words of stored files (media::transcript with file)",
      },
    ];
    log.set({
      media: {
        not_ready: abilities
          .filter((each) => !each.ready)
          .map((each) => each.does),
      },
    });
    return { abilities };
  })
);

/** media::on-job's own handler: observers get the event; the worker records it and returns it. */
export const onJobLive = implement(onJob, (event) =>
  Effect.gen(function* onJobHandler() {
    const log = yield* EvlogLogger;
    log.set({
      media: { id: event.id, stage: event.stage, status: event.status },
    });
    return event;
  })
);
