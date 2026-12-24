import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { visit } from "iii-effect-ui";

import { fromBefore } from "../old-figures.ts";
import { accounts, clock, now } from "../state.ts";
import { personalLimits } from "./live-limits.ts";

// The proxy returns stored headers. Schedule from completion so a slow
// read never overlaps the next one, including after a hidden tab wakes.
const polled = Atom.make((get) => {
  const list = get(accounts);
  if (!list.waiting && !AsyncResult.isInitial(list)) {
    const due = Date.now() + 60_000;
    const check = () => {
      if (!document.hidden && Date.now() >= due) {
        get.refresh(accounts);
      }
    };
    const timer = setTimeout(check, 60_000);
    document.addEventListener("visibilitychange", check);
    get.addFinalizer(() => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    });
  }
  return list;
});

export const liveLimits = Atom.make((get) => {
  const list = get(polled);
  get(now);
  const at = get(clock).read();
  // What an earlier visit read stays, under its age, until this visit has read the list itself.
  const shown =
    (AsyncResult.isSuccess(list) && !list.waiting) ||
    fromBefore(list, get(visit));
  const accountsRead = AsyncResult.getOrElse(list, () => null)?.accounts;
  const groups =
    shown && accountsRead !== undefined ? personalLimits(accountsRead, at) : [];
  const deadline = Math.min(
    ...groups.flatMap((group) =>
      group.rows.flatMap(({ balance }) => (balance ? [balance.reset] : []))
    )
  );
  if (Number.isFinite(deadline)) {
    const check = () => {
      get.refreshSelf();
    };
    const timer = setTimeout(check, deadline - at);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    get.addFinalizer(() => {
      clearTimeout(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    });
  }
  return { groups, at };
});
