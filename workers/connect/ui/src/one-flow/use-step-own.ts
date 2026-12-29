// Handing the sign-in of the person's own browser to a service's own worker: the dialog's step for
// it, and the sign-in started once the worker has it. Whose account it is, its row asks.
import { constVoid } from "effect/Function";
import { useAtomSet } from "iii-effect-ui/react";
import { useLayoutEffect, useRef, useState } from "react";

import { bringToSteps, dropAtSteps } from "../own-sign-in.ts";
import type { Flow, Step } from "./flow.ts";
import type { Service } from "./service.ts";
import type { Brought } from "./use-own-browser.ts";

type Bringing = Extract<Step, { readonly at: "bring" }>;

export const useStepOwn = (
  { id, name, ownBrowser: hosts = [] }: Service,
  /** Starts the sign-in that uses what was brought. */
  onBrought: (own: string | undefined) => void
) => {
  const bring = useAtomSet(bringToSteps, { mode: "promise" });
  const drop = useAtomSet(dropAtSteps);
  const [open, setOpen] = useState<{
    readonly own: string | undefined;
    readonly step: Bringing;
  }>();
  /** The press whose answer is waited for. */
  const press = useRef<string>(undefined);
  /** The row as it is when the worker has it: an account that came meanwhile is not this one's. */
  const begin = useRef(onBrought);
  useLayoutEffect(() => {
    begin.current = onBrought;
  });
  const leave = () => {
    press.current = undefined;
    setOpen(undefined);
  };
  const give = async (own: string | undefined, text: string) => {
    const of = crypto.randomUUID();
    press.current = of;
    setOpen({ own, step: { at: "bring", trying: of } });
    const { mark, said } = await bring({
      hosts,
      name,
      service: id,
      text: { value: text },
    });
    if (press.current !== of) {
      // Nobody waits for it any more: the next sign-in must not use it unasked.
      if (mark !== undefined) {
        drop({ mark, service: id });
      }
      return;
    }
    press.current = undefined;
    if (said !== undefined) {
      setOpen({ own, step: { at: "bring", said } });
      return;
    }
    setOpen(undefined);
    begin.current(own);
  };
  const flow: Flow | undefined =
    open === undefined ? undefined : { leftOut: [], step: open.step };
  const brought: Brought = {
    another:
      open?.own === undefined
        ? undefined
        : `If this is a different ${name} account from the one connected here, iii refuses it and ${name} signs it out in your browser too.`,
    busy: false,
    // Its question stands on the row, never in the dialog.
    confirm: constVoid,
    give: (text) => {
      void give(open?.own, text);
    },
    leave,
    refuse: constVoid,
  };
  return {
    brought,
    flow,
    leave,
    start: (own: string | undefined) => {
      setOpen({ own, step: { at: "bring" } });
    },
  };
};
