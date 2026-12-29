import assert from "node:assert/strict";

import type { PageRenderProps, PanelOpenRequest } from "@iii-dev/console-ui";
import type { fakeConsole } from "iii-effect-ui/testing";
import { act, createElement } from "react";
import type { ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished } from "vitest";

import { ConnectPage } from "../../ui/src/connect-page.tsx";
import type { ConsoleUi } from "../../ui/src/connect-page.tsx";
import { RowDialogs } from "../../ui/src/row-dialogs.ts";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let requests = 0;

export const mountConnections = async (
  client: ReturnType<typeof fakeConsole>,
  options: {
    readonly panels?: boolean;
    /** What the person answers when the console asks to confirm: no, unless told. */
    readonly confirms?: boolean;
    /** What opened Connections, when something did: a sign-in's tab that came back. */
    readonly context?: Readonly<Record<string, string>> | undefined;
  } = {}
) => {
  const tabs: { opener: string | null; closed: boolean; sent: string[] }[] = [];
  const console = "https://console.example.com/";
  const newTab = () => {
    const sent: string[] = [];
    const tab = {
      sent,
      opener: "console",
      closed: false,
      close: () => {
        tab.closed = true;
      },
      location: {
        replace: (next: string) => {
          sent.push(next);
        },
      },
    };
    tabs.push(tab);
    return tab;
  };
  // As ui/page-body.tsx's: asking for a tab opens it at once, whether or not anything uses it.
  const openTab = () => {
    const tab = newTab();
    return { console, host: "console.example.com", open: () => tab };
  };
  const opened: PanelOpenRequest[] = [];
  const prompts: string[] = [];
  /** What the page said out loud, by its number. */
  const said = new Map<number, string>();
  /** What its live region holds now. */
  let region = "";
  const host: ComponentProps<typeof ConnectPage>["host"] = { iii: client.iii };
  if (options.panels === true) {
    host.panels = {
      open: (request) => {
        opened.push(request);
      },
    };
  }
  const ui: ConsoleUi = {
    consoleAddress: () => console,
    openTab,
    PageShell: ({ children }) => createElement("div", null, children),
    PageHeader: ({ title }) => createElement("h1", null, title),
    PageMain: ({ children }) => createElement("main", null, children),
    LiveRegion: ({ announcement }) => {
      region = announcement?.text ?? "";
      if (announcement !== null) {
        said.set(announcement.seq, announcement.text);
      }
      return null;
    },
    Confirmation: ({ children }) =>
      createElement(
        RowDialogs,
        {
          value: {
            confirm: async ({ title }) => {
              prompts.push(title);
              return await Promise.resolve(options.confirms === true);
            },
          },
        },
        children
      ),
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  /** Closes the page, as every test does at its end. */
  const unmount = () => {
    act(() => {
      root.unmount();
    });
    container.remove();
  };
  onTestFinished(unmount);
  const open = async (
    id: string,
    context?: Readonly<Record<string, string>>
  ) => {
    const agents = id === "connect-coding-agents";
    await act(async () => {
      const props: PageRenderProps = { panelSide: "left", tabId: id };
      if (context !== undefined) {
        // The console numbers each request, and a page takes each one once.
        requests += 1;
        props.panelContext = { id: requests, pageId: id, context };
      }
      root.render(
        createElement(ConnectPage, {
          ...props,
          host,
          ui,
          which: agents ? "agents" : "connections",
        })
      );
      await Promise.resolve();
    });
    assert.equal(
      container.querySelector("h1")?.textContent,
      agents ? "Coding agents" : "Connections"
    );
  };
  await open("connect-accounts", options.context);
  /** The page left and opened again in the same tab: made anew, with its last lists if it kept them. */
  const reload = async () => {
    act(() => {
      root.render(null);
    });
    await open("connect-accounts");
  };
  const button = (label: string) => {
    const item = [...container.querySelectorAll("button")].find(
      (entry) =>
        (entry.getAttribute("aria-label") ?? entry.textContent) === label
    );
    assert.ok(item, label);
    return item;
  };
  const press = async (label: string) => {
    await act(async () => {
      button(label).click();
      await Promise.resolve();
    });
  };
  return {
    container,
    open,
    reload,
    calls: client.calls,
    timeouts: client.timeouts,
    fire: client.fire,
    said,
    region: () => region,
    prompts,
    opened,
    tabs,
    button,
    press,
    unmount,
  };
};

export const searchList = (container: HTMLElement) => {
  const search = container.querySelector<HTMLInputElement>(
    'input[type="search"]'
  );
  assert.ok(search);
  const find = (value: string) => {
    const native:
      | { readonly set?: (this: HTMLInputElement, next: string) => void }
      | undefined = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    );
    act(() => {
      assert.ok(native?.set);
      native.set.call(search, value);
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const list = () => {
    const items = container.querySelectorAll('[role="tabpanel"] > ul');
    assert.equal(items.length, 1);
    return items[0];
  };
  return { find, list, search };
};
