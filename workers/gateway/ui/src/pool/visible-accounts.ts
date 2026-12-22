import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { accounts } from "../state.ts";
import { pollVisible } from "./visible.ts";

// Poll settled lists while visible. Tab return resumes a paused timer.
export const visibleAccounts = Atom.make((get) => {
  const list = get(accounts);
  if (!AsyncResult.isInitial(list) && !list.waiting) {
    get.addFinalizer(
      pollVisible(document, () => {
        get.refresh(accounts);
      })
    );
  }
  return list;
});
