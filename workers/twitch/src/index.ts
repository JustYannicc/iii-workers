import "iii-effect/private";
import { Layer } from "effect";
import { guard, layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { accountLive, setChatColorLive, setProfileLive } from "./account.ts";
import { followedEvents, forgetting } from "./events.ts";
import { functionsLive } from "./functions.ts";
import { refusingLive, refusingWritesLive } from "./refusals.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import { sendsLive, socialLive } from "./social.ts";
import { watchingLive } from "./watching.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Followed channels, who is live, new broadcasts, clips and sending chat from a person's own Twitch account, behind the watching layer.",
  name: manifest.name,
  version: manifest.version,
});

// What sends something in the person's name and can run (a chat message, a clip, the chat colour, the bio) asks the rules
// before it runs, and runs only on their continue: a hold is refused, since nothing here can wait
// for a person. It then acts only on the person's approval of exactly that call, kept by
// approval-gate as a receipt and spent once (person-approval): put it in the deployment's
// always_ask. The rest (reads, the person's own settings, the descriptions a person reads, and
// refusals, which send nothing, those that would send or spend included) is served without the
// guard, so it does not stop while the rules are away.
const sends = serve(...sendsLive, setChatColorLive, setProfileLive).pipe(
  Layer.provide(guard())
);

// The functions, the two events of followed channels with the poll behind them, and the
// description connect needs, registered when the worker starts.
runMain(
  Layer.mergeAll(
    sends,
    followedEvents.layer,
    forgetting,
    serve(
      ...functionsLive,
      ...socialLive,
      ...accountLive,
      ...refusingLive,
      ...refusingWritesLive,
      ...watchingLive
    ),
    service.registered
  ).pipe(Layer.provide(settings.layer), Layer.provide(worker))
);
