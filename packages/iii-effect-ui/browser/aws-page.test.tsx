import type { Host, PageRegistration } from "@iii-dev/console-ui";
import { uiClasses } from "@iii-dev/console-ui/ui-classes";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vitest";
import { page, userEvent } from "vitest/browser";

import * as awsBody from "../../../workers/aws/ui/page-body.tsx";
import aws from "../../../workers/aws/ui/page.tsx";

import "../../../workers/aws/ui/styles.css";
import { fakeConsole, fakeImports, typedFailure } from "../src/testing.ts";
import { EmptyState, PageHeader, PageShell } from "./console.tsx";

const account = (account_id: string, account_name: string) => ({
  account_id,
  account_name,
  production: false,
  roles: ["Reader", "Admin"],
});
const FIRST = "111111119012";
const SECOND = "222222229012";
const ALONE = "333333333333";
const NUMBERS = [FIRST, SECOND, ALONE];

const answer = (id: string) => {
  switch (id) {
    case "aws::accounts::list": {
      return {
        accounts: [
          account(FIRST, "Sandbox"),
          account(SECOND, "Sandbox"),
          account(ALONE, "Live"),
        ],
        default: { account_id: SECOND, role: "Reader" },
        refreshed_at: null,
        sign_in: "example",
      };
    }
    case "aws::access::check": {
      return {
        ran: {
          account_id: FIRST,
          account_name: "Sandbox",
          production: false,
          role: "Reader",
          sign_in: "example",
        },
        text: [
          `User: arn:aws:sts::${FIRST}:assumed-role/Reader/ana@example.com is not authorized`,
        ],
        works: false,
      };
    }
    default: {
      throw new Error(`Unexpected page call: ${id}`);
    }
  }
};

const unregister = () => {
  // The host belongs to one render and is discarded with it.
};

const mount = async (width: number, answers = answer, count = 3) => {
  await page.viewport(width, 520);
  const pages: PageRegistration[] = [];
  const host: Host = {
    components: { EmptyState, PageHeader, PageShell },
    configForms: { register: () => unregister },
    functionCalls: { register: () => unregister },
    iii: fakeConsole(answers).iii,
    importModule: fakeImports(async () => await Promise.resolve(awsBody)),
    pages: {
      register: (entry) => {
        pages.push(entry);
        return unregister;
      },
    },
    path: "/",
    uiClasses,
    useTheme: () => "light",
  };
  aws(host);
  const [entry] = pages;
  if (!entry) {
    throw new Error("Expected a registered page");
  }
  const Page = entry.render;
  const pane = document.createElement("div");
  pane.dataset.iiiUi = "aws";
  pane.style.cssText =
    "position: fixed; inset: 0; overflow: hidden; background: white";
  document.body.append(pane);
  const root = createRoot(pane);
  onTestFinished(() => {
    root.unmount();
    pane.remove();
    delete document.documentElement.dataset.broadcast;
  });
  root.render(<Page panelSide="left" tabId="test" />);
  await expect.poll(() => pane.querySelectorAll("li").length).toBe(count);
  return pane;
};

/** The numbers that stand anywhere in the page: its text, a label, a tooltip. */
const written = (pane: Element) =>
  NUMBERS.filter((number) => pane.innerHTML.includes(number));

for (const width of [1000, 400]) {
  test(`no account number is in the page until it is pointed at (${width} px)`, async () => {
    const pane = await mount(width);
    expect(written(pane)).toEqual([]);
    const [first, second, alone] = pane.querySelectorAll("li");
    // Two accounts with one name stay apart, in the row, for a reader and as the default.
    expect(first?.textContent).toContain("ending in 19012");
    expect(second?.textContent).toContain("ending in 29012");
    expect(alone?.textContent).not.toContain("ending in");
    expect(pane.querySelector(".aws-ui-bar")?.textContent).toContain(
      "Sandbox ending in 29012 · Reader"
    );
    expect(
      pane.querySelector('[aria-label="Role in Sandbox ending in 19012"]')
    ).not.toBeNull();
    const cover = first?.querySelector("[data-private]");
    if (!(cover instanceof HTMLElement)) {
      throw new TypeError("Expected a covered number");
    }
    expect(cover.getAttribute("aria-label")).toBe(
      "Show account number of Sandbox ending in 19012"
    );
    const before = cover.getBoundingClientRect();
    await userEvent.hover(cover);
    await expect.poll(() => written(pane)).toEqual([FIRST]);
    const after = cover.getBoundingClientRect();
    expect([after.x, after.y]).toEqual([before.x, before.y]);
    await userEvent.unhover(cover);
    await expect.poll(() => written(pane)).toEqual([]);
    cover.focus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => written(pane)).toEqual([FIRST]);
    document.documentElement.dataset.broadcast = "";
    await expect.poll(() => written(pane)).toEqual([]);
  });
}

test("a refusal in AWS's own words names neither the number nor who asked", async () => {
  const pane = await mount(1000);
  const [first] = pane.querySelectorAll("li");
  const check = [...(first?.querySelectorAll("button") ?? [])].find(
    (button) => button.textContent === "Check access"
  );
  check?.click();
  await expect
    .poll(() => first?.querySelector("output")?.textContent)
    .toContain("AWS refused a read as Reader in Sandbox");
  expect(first?.querySelector("output")?.textContent).toContain("…9012");
  expect(written(pane)).toEqual([]);
  expect(pane.innerHTML).not.toContain("ana@example.com");
});

test("a listing AWS refuses names neither the number nor who asked", async () => {
  const pane = await mount(
    1000,
    (id) => {
      throw typedFailure(id, {
        _tag: "AwsRefused",
        reason: `No access to account ${FIRST} for ana@example.com`,
        status: 403,
      });
    },
    0
  );
  await expect.poll(() => pane.textContent).toContain("…9012");
  expect(written(pane)).toEqual([]);
  expect(pane.innerHTML).not.toContain("ana@example.com");
});
