// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";
import { callersLayer } from "onepassword/login-provider";

import manifest from "../package.json" with { type: "json" };
import { deskLayer, READER } from "./desk.ts";
import { findLoginsLive, releaseLoginLive } from "./logins.ts";
import { showNotice } from "./notice.ts";
import { serveParent, throughApp } from "./reader.ts";
import { settings } from "./settings.ts";

// The worker's name is the package name; the engine address comes from III_URL, else the local default.
const worker = layer({
  connections: manifest.connections,
  description:
    "Offers the person's website logins from the 1Password app on their own computer to iii's browser, unlocked by them for each sign-in.",
  name: manifest.name,
  version: manifest.version,
});

if (process.argv[2] === READER) {
  // The process one sign-in reads 1Password with (src/desk.ts starts it). It joins no engine.
  serveParent(throughApp);
} else {
  runMain(
    serve(findLoginsLive, releaseLoginLive).pipe(
      Layer.provide(
        Layer.mergeAll(
          settings.layer,
          callersLayer,
          deskLayer({
            entry: import.meta.filename,
            notice: showNotice,
          })
        )
      ),
      Layer.provide(worker)
    )
  );
}
