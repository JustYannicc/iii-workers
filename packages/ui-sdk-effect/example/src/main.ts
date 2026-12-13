// The page's entry: mounts Settings into #app with an AtomRegistry for its atoms.
import "./page.css";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as BrowserHost from "effect/ui/html/BrowserHost";

import { Settings } from "./settings.ts";

const app = document.querySelector("#app");
if (app !== null) {
  Effect.runFork(
    Layer.launch(
      BrowserHost.mount(Settings, {}, app).pipe(
        Layer.provide(AtomRegistry.layer)
      )
    )
  );
}
