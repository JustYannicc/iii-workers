// Each worker's page as the console registers it, opened, left and opened again in one tab. The
// second visit's answers are held back, so what it shows before them can only be the last data.
import type { Host, PageRegistration } from "@iii-dev/console-ui";
import { uiClasses } from "@iii-dev/console-ui/ui-classes";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vitest";

import apps from "../../../workers/apps/ui/page.tsx";
import aws from "../../../workers/aws/ui/page.tsx";
import capture from "../../../workers/capture/ui/page.tsx";
import dictionary from "../../../workers/dictionary/ui/page.tsx";
import githubRunner from "../../../workers/github-runner/ui/page.tsx";
import greeter from "../../../workers/greeter/ui/page.tsx";
import inbox from "../../../workers/inbox/ui/page.tsx";
import packageUpdates from "../../../workers/package-updates/ui/page.tsx";
import podcasts from "../../../workers/podcasts/ui/page.tsx";
import sampleService from "../../../workers/sample-service/ui/page.tsx";
import { fakeConsole, typedFailure } from "../src/testing.ts";

/** What each function answers, by its id. */
type Answers = Readonly<Record<string, Schema.Json>>;

interface Example {
  /** The engine's answers on the first visit, and after something changed elsewhere. */
  readonly before: Answers;
  readonly after: Answers;
  /** The buttons that act on the data: locked until this visit's answer is there. */
  readonly acts: readonly string[];
  readonly name: string;
  readonly setup: (host: Host) => void;
}

/** A page of one read, whose answer names one thing. */
const example = (
  name: string,
  setup: Example["setup"],
  functionId: string,
  answer: (thing: string) => Schema.Json,
  acts: readonly string[] = []
): Example => ({
  acts,
  after: { [functionId]: answer("Kingfisher") },
  before: { [functionId]: answer("Goldcrest") },
  name,
  setup,
});

const question = (title: string) => ({
  asker: "an agent",
  body: "Which one should I use?",
  id: "question-1",
  kind: "question",
  prompts: [
    {
      choices: ["Keep", "Skip"],
      freeText: false,
      label: "Choose",
      multiple: false,
    },
  ],
  raisedAt: 1_700_000_000_000,
  status: "open",
  title,
});
const waiting = example("inbox", inbox, "inbox::list", (title) => ({
  items: [question(title)],
  stockAvailable: true,
}));

const automation = (name: string) => ({
  "apps::automations::get": {
    automation: {
      changedAt: 1,
      createdAt: 1,
      description: "",
      id: "calendar",
      name,
      on: true,
      removed: false,
      revision: 1,
      steps: [{ id: "end", kind: "stop", title: "Stop" }],
      trigger: { kind: "byHand" },
    },
    diagram: { edges: [], nodes: [] },
    runs: [],
  },
  "apps::automations::list": {
    automations: [
      {
        description: "",
        id: "calendar",
        name,
        needsEvent: false,
        on: true,
        removed: false,
        startedBy: "by hand",
      },
    ],
    canSave: true,
  },
  "apps::get": {
    app: "calendar",
    automations: [],
    description: "",
    diagrams: [],
    events: [],
    kind: "automation",
    on: true,
    part_of_iii: false,
    starts: { events: [], queues: [], schedules: [], web_addresses: [] },
    title: name,
    tools: [],
  },
  "apps::list": {
    apps: [
      {
        app: "calendar",
        counts: {
          events: 0,
          reactions: 0,
          schedules: 0,
          tools: 0,
          web_addresses: 0,
        },
        description: "",
        kind: "automation",
        on: true,
        part_of_iii: false,
        title: name,
      },
    ],
  },
});
const automations: Example = {
  acts: [],
  after: automation("Kingfisher"),
  before: automation("Goldcrest"),
  name: "apps",
  setup: apps,
};

const examples: readonly Example[] = [
  automations,
  example(
    "aws",
    aws,
    "aws::accounts::list",
    (account_name) => ({
      accounts: [
        {
          account_id: "111122223333",
          account_name,
          production: false,
          roles: ["Reader"],
        },
      ],
      default: null,
      refreshed_at: null,
      sign_in: "work",
    }),
    ["Set default", "Check access", "Refresh from AWS"]
  ),
  example("capture", capture, "capture::recent", (title) => [
    {
      audio: "",
      createdAt: 1_700_000_000_000,
      id: "capture-1",
      source: "mac",
      text: "A note",
      title,
      truncated: false,
    },
  ]),
  example(
    "dictionary",
    dictionary,
    "dictionary::list",
    (word) => ({
      entries: [
        {
          added_at: "2026-01-01T10:00:00.000Z",
          replaces: [],
          source: "him",
          status: "active",
          uses: 1,
          word,
        },
      ],
      unchanged: false,
      version: 1,
    }),
    ["Remove"]
  ),
  example("github-runner", githubRunner, "github-runner::status", (name) => ({
    label: "own-machine",
    problem: null,
    repositories: [
      {
        last_job: null,
        repository: `birds/${name}`,
        state: "waiting",
        why: null,
      },
    ],
  })),
  example("greeter", greeter, "greeter::greet", (message) => ({ message })),
  waiting,
  example(
    "package-updates",
    packageUpdates,
    "package-updates::status",
    (name) => ({
      checkedAt: "2026-01-01T10:00:00.000Z",
      message: "",
      packages: [{ current: "1.0.0", latest: "1.1.0", name, reason: "New" }],
    })
  ),
  example("podcasts", podcasts, "podcasts::feeds::list", (title) => ({
    feeds: [
      {
        added_at: "2026-01-01T10:00:00.000Z",
        description: "",
        episodes: 1,
        followed: true,
        host: "shows.example.com",
        id: "feed-1",
        medium: "podcast",
        private: false,
        title,
      },
    ],
  })),
  example(
    "sample-service",
    sampleService,
    "sample-service::items::list",
    (name) => ({ items: [{ id: "item-1", name, price: 100 }] })
  ),
];

const unregister = () => {
  // The host belongs to one test and is discarded with it.
};

/** The console's tab with one worker's script loaded, on an engine that can hold its answers. */
const tab = ({ before, setup }: Example) => {
  let answers = before;
  let failure: Error | undefined;
  let held: Deferred.Deferred<undefined> | undefined;
  const pages: PageRegistration[] = [];
  setup({
    components: {},
    configForms: { register: () => unregister },
    functionCalls: { register: () => unregister },
    iii: fakeConsole(async (id) => {
      if (held !== undefined) {
        await Effect.runPromise(Deferred.await(held));
      }
      if (failure !== undefined) {
        throw failure;
      }
      if (!(id in answers)) {
        throw new Error(`Unexpected page call: ${id}`);
      }
      return answers[id];
    }).iii,
    pages: {
      register: (entry) => {
        pages.push(entry);
        return unregister;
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
  return {
    /** From now on every call fails like this. */
    fail: (like: Error) => {
      failure = like;
      if (held !== undefined) {
        Deferred.doneUnsafe(held, Effect.succeed(undefined));
      }
    },
    hold: () => {
      held = Deferred.makeUnsafe<undefined>();
    },
    open: () => {
      const pane = document.createElement("div");
      pane.style.cssText = "position: fixed; inset: 0; overflow: hidden";
      document.body.append(pane);
      const root = createRoot(pane);
      let open = true;
      const leave = () => {
        if (open) {
          open = false;
          root.unmount();
          pane.remove();
        }
      };
      onTestFinished(leave);
      const Page = entry.render;
      root.render(<Page panelSide="left" tabId="test" />);
      return {
        /** Whether each button by one of these names is locked. */
        locked: (names: readonly string[]) =>
          names.map(
            (name) =>
              [...pane.querySelectorAll("button")].find(
                ({ textContent }) => textContent === name
              )?.disabled
          ),
        leave,
        press: (name: string) => {
          [...pane.querySelectorAll("button")]
            .find(({ textContent }) => textContent === name)
            ?.click();
        },
        text: () => pane.textContent,
      };
    },
    release: (next: Answers) => {
      answers = next;
      if (held !== undefined) {
        Deferred.doneUnsafe(held, Effect.succeed(undefined));
      }
    },
  };
};

/** A call that failed with one of iii's codes. */
const coded = (code: string) => Object.assign(new Error(code), { code });

/** Opens the page, waits for its first answer, and leaves. */
const seenOnce = async (of: Example) => {
  const console = tab(of);
  const first = console.open();
  await expect.poll(first.text).toContain("Goldcrest");
  expect(first.text()).not.toContain("Updating…");
  first.leave();
  return console;
};

for (const each of examples) {
  const { acts, after, name } = each;
  test(`${name} shows its last data at once on the second visit, then what changed`, async () => {
    const console = await seenOnce(each);
    console.hold();
    const second = console.open();
    await expect.poll(second.text).toContain("Goldcrest");
    expect(second.text()).toContain("Updating…");
    expect(second.locked(acts)).toEqual(acts.map(() => true));

    console.release(after);
    await expect.poll(second.text).toContain("Kingfisher");
    expect(second.text()).not.toContain("Goldcrest");
    expect(second.text()).not.toContain("Updating…");
    expect(second.locked(acts)).toEqual(acts.map(() => false));
  });

  test(`${name} says how old its data is when no fresh answer can be had`, async () => {
    const console = await seenOnce(each);
    console.fail(coded("TIMEOUT"));
    const second = console.open();
    await expect
      .poll(second.text)
      .toContain("Couldn’t update. This is from less than a minute ago.");
    expect(second.text()).toContain("Goldcrest");
    expect(second.locked(acts)).toEqual(acts.map(() => true));
  });

  test(`${name} shows nothing more of its data once a read is refused`, async () => {
    const console = await seenOnce(each);
    console.hold();
    const second = console.open();
    await expect.poll(second.text).toContain("Goldcrest");
    console.fail(coded("FORBIDDEN"));
    await expect.poll(second.text).not.toContain("Goldcrest");
    second.leave();
    console.hold();
    const third = console.open();
    await expect.poll(third.text).not.toBe("");
    expect(third.text()).not.toContain("Goldcrest");
  });
}

test("an answer can be picked while the Inbox is updating, and sent once it is fresh", async () => {
  const console = await seenOnce(waiting);
  console.hold();
  const second = console.open();
  await expect.poll(second.text).toContain("Goldcrest");
  second.press("Keep");
  await expect.poll(() => second.locked(["Send answer"])).toEqual([true]);
  console.release(waiting.after);
  await expect.poll(() => second.locked(["Send answer"])).toEqual([false]);
});

const CONTROLS = ["Run now", "Remove"];
/** The automation's row in the list: its title, and that it never ran. */
const ROW = "GoldcrestHas not run yet";

test("an automation opened from the last list is run or removed only once it is fresh", async () => {
  const console = await seenOnce(automations);
  console.hold();
  const second = console.open();
  await expect.poll(second.text).toContain("Goldcrest");
  second.press(ROW);
  await expect.poll(second.text).toContain("All apps");
  expect(second.locked(CONTROLS)).toEqual([undefined, undefined]);
  second.leave();

  // Once its own view was read too, it is there at once, and still nothing acts on it.
  console.release(automations.before);
  const third = console.open();
  await expect.poll(third.text).toContain("Goldcrest");
  third.press(ROW);
  await expect.poll(() => third.locked(CONTROLS)).toEqual([false, false]);
  third.leave();
  console.hold();
  const fourth = console.open();
  await expect.poll(fourth.text).toContain("Goldcrest");
  fourth.press(ROW);
  await expect.poll(() => fourth.locked(CONTROLS)).toEqual([true, true]);
  expect(fourth.text()).toContain("Updating…");
  console.release(automations.before);
  await expect.poll(() => fourth.locked(CONTROLS)).toEqual([false, false]);
  expect(fourth.text()).not.toContain("Updating…");
});

test("an automation run right before leaving does not come back as it was", async () => {
  const console = await seenOnce(automations);
  const second = console.open();
  await expect.poll(second.text).toContain("Goldcrest");
  second.press(ROW);
  await expect.poll(() => second.locked(CONTROLS)).toEqual([false, false]);
  console.hold();
  second.press("Run now");
  second.leave();
  const third = console.open();
  await expect.poll(third.text).not.toBe("");
  expect(third.text()).not.toContain("Goldcrest");
});

test("an automation whose runs cannot be read again says so", async () => {
  const console = await seenOnce(automations);
  const second = console.open();
  await expect.poll(second.text).toContain("Goldcrest");
  second.press(ROW);
  await expect.poll(second.text).toContain("It has not run yet.");
  expect(second.text()).not.toContain("Couldn’t update.");
  console.fail(coded("TIMEOUT"));
  second.press("Refresh");
  await expect.poll(second.text).toContain("Couldn’t update.");
});

/** The Inbox's own failure, as its worker answers it. */
const inboxSays = (reason: "forbidden" | "unavailable") =>
  typedFailure("inbox::list", { _tag: "InboxError", reason });

test("a console the Inbox shows nothing to keeps nothing of an earlier visit", async () => {
  const console = await seenOnce(waiting);
  console.hold();
  const second = console.open();
  await expect.poll(second.text).toContain("Goldcrest");
  console.fail(inboxSays("forbidden"));
  await expect.poll(second.text).toContain("Not shown in the console");
  expect(second.text()).not.toContain("Goldcrest");
  expect(second.locked(["Send answer"])).toEqual([undefined]);
  second.leave();
  console.hold();
  const third = console.open();
  await expect.poll(third.text).toContain("Opening the Inbox");
  expect(third.text()).not.toContain("Goldcrest");
});

test("an Inbox whose store is away keeps its questions, which nobody can answer meanwhile", async () => {
  const console = await seenOnce(waiting);
  console.fail(inboxSays("unavailable"));
  const second = console.open();
  await expect.poll(second.text).toContain("Couldn’t update.");
  expect(second.text()).toContain("Goldcrest");
  second.press("Keep");
  await expect.poll(() => second.locked(["Send answer"])).toEqual([true]);
});
