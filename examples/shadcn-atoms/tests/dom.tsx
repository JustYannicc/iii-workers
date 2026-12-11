// Mounting and changing a page inside React's `act`, on the browser tests/setup.ts provides.
import { RegistryContext } from "@effect/atom-react";
import type { AtomRegistry } from "effect/reactivity";
import { act } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";

let mounted: { readonly root: Root; readonly container: HTMLElement }[] = [];

/** Runs `change` inside `act`, so React and the atoms settle before the test reads the page. */
export const settle = async (change: () => unknown) => {
  await act(async () => {
    await change();
  });
};

/** Unmounts every page still mounted, so one failed test leaves nothing for the next. */
export const cleanup = async () => {
  const pages = mounted;
  mounted = [];
  await settle(() => {
    for (const page of pages) {
      page.root.unmount();
    }
  });
  for (const page of pages) {
    page.container.remove();
  }
};

/** Mounts `page` in a new container, reading its atoms from `registry` when one is given. */
export const render = async (
  page: ReactNode,
  registry?: AtomRegistry.AtomRegistry
) => {
  await cleanup();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted.push({ container, root });
  await settle(() => {
    root.render(
      registry === undefined ? (
        page
      ) : (
        <RegistryContext.Provider value={registry}>
          {page}
        </RegistryContext.Provider>
      )
    );
  });
  return container;
};
