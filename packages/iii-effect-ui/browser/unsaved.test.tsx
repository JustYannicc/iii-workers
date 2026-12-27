// What a person typed and did not send: the page tells the console, which asks before it closes it.
import type { Host, PageRegistration } from "@iii-dev/console-ui";
import { uiClasses } from "@iii-dev/console-ui/ui-classes";
import { constVoid } from "effect/Function";
import type * as Schema from "effect/Schema";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vitest";
import { page } from "vitest/browser";

import * as dictionaryBody from "../../../workers/dictionary/ui/page-body.tsx";
import dictionary from "../../../workers/dictionary/ui/page.tsx";
import * as inboxBody from "../../../workers/inbox/ui/page-body.tsx";
import inbox from "../../../workers/inbox/ui/page.tsx";
import type { PageModule } from "../src/page-from-module.ts";
import { fakeConsole, fakeImports } from "../src/testing.ts";
import { EmptyState, PageHeader, PageShell } from "./console.tsx";

/** Opens a worker's page, and keeps what it last told the console of unsaved work. */
const open = (
  setup: (host: Host) => void,
  body: PageModule,
  answer: (id: string) => Schema.Json
) => {
  const pages: PageRegistration[] = [];
  const engine = fakeConsole(answer);
  setup({
    components: { EmptyState, PageHeader, PageShell },
    configForms: { register: () => constVoid },
    functionCalls: { register: () => constVoid },
    iii: engine.iii,
    importModule: fakeImports(async () => await Promise.resolve(body)),
    pages: {
      register: (entry) => {
        pages.push(entry);
        return constVoid;
      },
    },
    path: "/",
    uiClasses,
    useTheme: () => "light",
  });
  const [entry] = pages;
  if (!entry) {
    throw new Error("Expected a registered worker page");
  }
  const pane = document.createElement("div");
  document.body.append(pane);
  const root = createRoot(pane);
  let unsaved: boolean | string | undefined;
  const Page = entry.render;
  root.render(
    <Page
      panelSide="left"
      setDirty={(said) => {
        unsaved = said;
      }}
      tabId="test"
    />
  );
  const leave = () => {
    root.unmount();
    pane.remove();
  };
  return { changed: engine.fire, leave, unsaved: () => unsaved };
};

test("a word typed and not added is unsaved until its field is empty or the page is left", async () => {
  const pane = open(dictionary, dictionaryBody, () => ({
    entries: [],
    unchanged: false,
    version: 1,
  }));
  const word = page.getByLabelText("Word", { exact: true });
  await word.fill("Goldcrest");
  await expect.poll(pane.unsaved).toBe(true);
  await word.fill("");
  await expect.poll(pane.unsaved).toBe(false);
  await page.getByLabelText("Heard as").fill("gold crest");
  await expect.poll(pane.unsaved).toBe(true);
  pane.leave();
  expect(pane.unsaved()).toBe(false);
});

test("an answer begun in the Inbox is unsaved until its question is closed", async () => {
  let status = "open";
  const pane = open(inbox, inboxBody, (id) => {
    if (id !== "inbox::list") {
      throw new Error(`Unexpected page call: ${id}`);
    }
    return {
      items: [
        {
          asker: "an agent",
          body: "Which one should I use?",
          id: "question-1",
          kind: "question",
          prompts: [
            { choices: [], freeText: true, label: "Say", multiple: false },
          ],
          raisedAt: 1_700_000_000_000,
          status,
          title: "Goldcrest",
        },
      ],
      stockAvailable: true,
    };
  });
  onTestFinished(pane.leave);
  await page.getByLabelText("Write an answer").fill("The small one");
  await expect.poll(pane.unsaved).toBe(true);
  status = "expired";
  await pane.changed("inbox::on-settled");
  await expect.poll(pane.unsaved).toBe(false);
});
