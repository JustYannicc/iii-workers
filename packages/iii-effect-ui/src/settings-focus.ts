import { useEffect, useRef } from "react";

import { bring } from "./bring.ts";
import { pointer } from "./settings-fields.ts";

const reveal = (root: HTMLElement, target: HTMLElement) => {
  for (
    let parent = target.parentElement;
    parent && parent !== root;
    parent = parent.parentElement
  ) {
    if (parent instanceof HTMLDetailsElement) {
      parent.open = true;
    }
  }
  bring(target, "center");
  target.focus({ preventScroll: true });
};

// The console rebuilds the path array on draft edits. Only a new link or
// configuration entry should move focus, even if another form has the same fields.
export const useSettingsFocus = (
  id: string,
  focusField: readonly string[] | undefined,
  modelsReady: boolean
) => {
  const root = useRef<HTMLElement>(null);
  const path = pointer(focusField ?? []);
  useEffect(() => {
    const form = root.current;
    if (!form || !id || !path) {
      return;
    }
    const row = form.querySelector(`[data-setting-path="${CSS.escape(path)}"]`);
    const target =
      row instanceof HTMLElement && row.matches("summary")
        ? row
        : (row?.querySelector<HTMLElement>(
            "[data-field]:not(fieldset), button:enabled"
          ) ?? row?.querySelector("fieldset"));
    if (target) {
      reveal(form, target);
    }
  }, [id, path]);

  // While models load the trigger is disabled. Hand focus on only if the
  // person is still waiting on this fieldset.
  useEffect(() => {
    if (modelsReady && path) {
      root.current
        ?.querySelector<HTMLButtonElement>(
          `[data-setting-path="${CSS.escape(path)}"] fieldset:focus button:enabled`
        )
        ?.focus({ preventScroll: true });
    }
  }, [modelsReady, path]);
  return root;
};
