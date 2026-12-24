// The page's state, data and calls, as Effect atoms: no React here, so tests read them directly.
// Each call goes through the worker's own contract (src/contracts.ts), typed failures included.
import * as Duration from "effect/Duration";
import * as Atom from "effect/reactivity/Atom";
import { action, query } from "iii-effect-ui";
import { configChangeId } from "iii-effect/client";

import { greet, welcome } from "../../src/contracts.ts";

/** The name typed in the field. */
export const name = Atom.make("");

/** The name once typing pauses, so the preview does not call the engine on every key. */
export const settledName = name.pipe(Atom.debounce(Duration.millis(250)));

/**
 * What greeter::greet says for the settled name. It reads again when the name settles, and when
 * the greeting word changes in iii's settings (the worker's on-config-change runs), wherever it
 * was changed.
 */
export const preview = query(
  greet,
  (get) => ({ name: get(settledName) }),
  [configChangeId("greeter")],
  {
    // The input is what the person typed, which is kept only where a page says so: a name to greet
    // is no secret.
    remember: true,
  }
);

/** Whether the welcome sheet is open: the sheet's `open` and `onOpenChange`, through useAtom. */
export const welcoming = Atom.make(false);

/** greeter::welcome, called when the person asks. */
export const welcomeName = action(welcome);
