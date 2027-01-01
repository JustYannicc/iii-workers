// notifications decides what to say, even for its welcome and test notices.
import { Effect } from "effect";
import { implement } from "iii-effect";

import { tellWay } from "./contracts.ts";
import { decisionOrigin, publish } from "./ntfy.ts";
import { deviceFor, ringRevision, withdrawRevision } from "./revisions.ts";

const SENDER = "notifications";
const ordinary = { message: "Open iii to see it.", urgentPriority: 4 };
const fallback = { title: "A chat has something for you", ...ordinary };

/** The publisher accepts only these combinations with a link to the console. */
export const WAY_WORDS = [
  {
    title: "This device now gets notices from iii",
    message: "It was switched on in iii's settings.",
    urgentPriority: 3,
  },
  {
    title: "A test from iii",
    message: "It works. There is nothing to do.",
    urgentPriority: 3,
  },
  fallback,
  { title: "iii has something for you", ...ordinary },
  { title: "A chat needs you", ...ordinary },
  { title: "A chat failed", ...ordinary },
  { title: "A chat stands at a usage limit", ...ordinary },
  { title: "A chat is finished", ...ordinary },
] as const;

export const tellWayLive = (send = publish) =>
  implement(tellWay, (input) =>
    Effect.gen(function* answerNotifications() {
      if (!(yield* deviceFor(SENDER))) {
        return { result: "refused" as const };
      }
      if (input.op === "take-back") {
        return { result: yield* withdrawRevision(SENDER, input, send) };
      }
      const words =
        WAY_WORDS.find(({ title }) => title === input.title) ?? fallback;
      const origin = decisionOrigin(process.env.NOTIFY_CONSOLE_URL ?? "");
      const result = yield* ringRevision(SENDER, input, send, () =>
        Effect.succeed({
          title: words.title,
          message: words.message,
          priority: input.urgent ? words.urgentPriority : 3,
          ...(origin !== undefined && { click: `${origin}/` }),
        })
      );
      return { result };
    })
  );
