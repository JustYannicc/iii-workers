// A page whose body loads when somebody opens it. The body is a `module` asset; page.js keeps every
// registration and passes `pageFromModule(…)` as the page's `render`. It is in every page.js, which
// the console runs on each visit, so it imports React alone: no Effect, no Schema, not this package.
//
// From JustYannicc/workers 44c09afe6a, packages/console-ui/page-from-module.mjs (Apache-2.0), typed.
// Replaced by `@iii-dev/console-ui/page-from-module` once that is published.
import type {
  Host,
  PageHeaderProps,
  PageRenderProps,
} from "@iii-dev/console-ui";
import {
  createElement as h,
  useLayoutEffect,
  useSyncExternalStore,
} from "react";
import type { ComponentType, CSSProperties } from "react";

/** The page's header while its body loads: what the page itself shows, so nothing moves when it arrives. */
export type PageFromModuleOptions = Pick<
  PageHeaderProps,
  "description" | "icon"
> & {
  /** The class the page puts on its own `PageShell`. */
  readonly className?: string;
  readonly title: string;
};

/** What the body, the module's default export, is given: the page's props, live, and the host. */
export type PageBodyProps = PageRenderProps & { readonly host: Host };

/** The module a page is loaded from. */
export interface PageModule {
  readonly default?: ComponentType<PageBodyProps>;
}

interface Loaded {
  readonly Body?: ComponentType<PageBodyProps>;
  readonly failures: number;
  readonly loading: boolean;
}

const NOTICE: CSSProperties = {
  display: "grid",
  flex: 1,
  minHeight: 0,
  overflowY: "auto",
  placeContent: "safe center",
};

/**
 * Reload the tab, but only while the console answers: a reload against one that is down would
 * replace the workspace with the browser's error page. A redirect is an answer too: a sign-in in
 * front of the console that ran out. With unsaved work in a pane the browser asks first.
 */
const reloadTab = async () => {
  try {
    const shell = await fetch(document.baseURI, {
      cache: "no-store",
      redirect: "manual",
    });
    if (shell.ok || shell.type === "opaqueredirect") {
      window.location.reload();
    }
  } catch (error) {
    console.warn("[iii-ui] the console does not answer", error);
  }
};

/**
 * Call it in `setup`, once per page: what is loaded belongs to the component it returns, so all
 * panes of the page share it. `path` is written out, `"<worker>/page-body.js"`, since the build
 * looks for it. Kept in a store rather than behind `React.lazy`: Suspense holds content back for up
 * to 300 ms after it showed a fallback, and shows one even for code that is already here.
 *
 * The components come from `host`, not from an import of `@iii-dev/console-ui`, which only
 * resolves inside a running console. The shell has no `data-autofocus` of its own: from ade 1.18.1
 * on (iii-hq/workers#2437) the console waits for one, and gives the keys to the body's column when
 * it mounts. An older console looks only once, so the first time the page is opened, PageDown and
 * the like work after a click in it.
 *
 * `Own` is what the body needs besides `PageBodyProps`, handed over in `render`: which of a
 * script's pages it is, where two share one body.
 */
export const pageFromModule = <Own = unknown>(
  host: Host,
  path: string,
  { className, description, icon, title }: PageFromModuleOptions
): ComponentType<PageRenderProps & Own> => {
  const { EmptyState, PageHeader, PageShell } = host.components;
  if (!EmptyState || !PageHeader || !PageShell) {
    throw new Error("this console lacks a component the page's frame needs");
  }
  let state: Loaded = { failures: 0, loading: false };
  const listeners = new Set<() => void>();
  const read = () => state;
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const update = (change: Partial<Loaded>) => {
    state = { ...state, ...change };
    for (const listener of listeners) {
      listener();
    }
  };

  const load = async () => {
    if (state.Body || state.loading || !host.importModule) {
      return;
    }
    update({ loading: true });
    try {
      const { default: Body } = await host.importModule<PageModule>(path);
      if (!Body) {
        throw new Error("no default export");
      }
      update({ Body, loading: false });
    } catch (error) {
      console.error(`[iii-ui] failed to load the page ${path}`, error);
      update({ failures: state.failures + 1, loading: false });
    }
  };

  const notice = ({ failures, loading }: Loaded) => {
    if (!host.importModule) {
      return h(EmptyState, {
        description:
          "This ADE cannot load the page. Update the ade worker, then reload this tab.",
        title: `${title} needs a newer ADE`,
      });
    }
    if (failures === 0) {
      return null;
    }
    const again = { label: "Try again", onClick: load };
    // Browsers answer a failed import from memory. A console that does not ask under a new address
    // then fails every new try, and only a reload helps.
    const reload = { label: "Reload the tab", onClick: reloadTab };
    return h(EmptyState, {
      actions: failures > 1 ? [again, reload] : [again],
      description: loading
        ? "Trying again…"
        : "Check that the ADE is running, then try again.",
      title: `${title} could not be loaded`,
    });
  };

  return function PageFromModule(props) {
    const current = useSyncExternalStore(subscribe, read, read);
    // A layout effect: the request leaves before the browser paints.
    useLayoutEffect(() => {
      load().catch(console.error);
    }, []);
    if (current.Body) {
      return h(current.Body, { ...props, host });
    }
    const message = notice(current);
    return h(
      PageShell,
      { "aria-busy": current.loading, "aria-label": title, className },
      h(PageHeader, {
        description,
        icon,
        onClose: props.onRequestClose,
        title,
      }),
      message && h("div", { role: "alert", style: NOTICE }, message)
    );
  };
};
