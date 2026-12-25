// One administrator's browser tab on the console, driven by lines on stdin:
//   panels            every panel of the Models page shows figures or says what it waits for
//   pictures <name>   the whole page, light and dark, wide and at phone width
//   figure <text>     wait until the page shows <text>, without touching it
//   mark, then fresh  wait until the panels were read again on a connection opened after the mark
//   strangers         another website, or a name pointed at this machine, gets nothing
// Each answers one line: BROWSER <command> ok|failed [seconds], for fresh the seconds since the mark.
// It fails at the end if the page ever asked for anything but the console's own address.
// Usage: node browser.mjs <console url> <picture folder>
// CHROMIUM names a browser other than the one Playwright installed.
import { once } from "node:events";
import { request } from "node:http";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

import { chromium } from "playwright";

const [address, folder] = process.argv.slice(2);
const { origin, host } = new URL(address);
const PANELS = [
  // A young pool has no closed quarter-hour yet and says so under the same heading.
  '[aria-label="Left right now"]',
  '[data-gateway-team="gauges"]',
  '[data-gateway-team="health"]',
  '[data-gateway-team="weeks"]',
  '[data-gateway-team="usage"]',
  '[data-gateway-team="tools"]',
  '[data-gateway-team="forecast"]',
];
const READS = [
  "pool",
  "health",
  "gauges",
  "claude-weeks",
  "usage",
  "tools",
  "planning-status",
  "live-limits",
].map((name) => `gateway::team::${name}`);
const WAIT = 330_000;

const seconds = (from, to) => String(Math.round((to - from) / 1000));
const say = (command, passed, detail = "") => {
  console.log(
    `BROWSER ${command} ${passed ? "ok" : "failed"}${detail && ` ${detail}`}`
  );
  if (!passed) process.exitCode = 1;
};

const browser = await chromium.launch(
  process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {}
);
const context = await browser.newContext({
  viewport: { width: 1440, height: 1000 },
});
const page = await context.newPage();
const outside = new Set();
const note = (url) => {
  const to = new URL(url);
  if (
    ["http:", "https:", "ws:", "wss:"].includes(to.protocol) &&
    to.host !== host
  )
    outside.add(to.origin);
};
context.on("request", (request) => note(request.url()));
let marked = Infinity;
let freshAt;
const read = new Set();
page.on("websocket", (socket) => {
  note(socket.url());
  const opened = performance.now();
  socket.on("framereceived", ({ payload }) => {
    if (opened < marked) return;
    const frame = JSON.parse(String(payload));
    if (frame.type !== "invocationresult") return;
    // Balances may still wait for their first quarter-hour. Their refusal is the pool's answer.
    if (frame.error && frame.function_id !== "gateway::team::live-limits")
      return;
    read.add(frame.function_id);
    if (READS.every((id) => read.has(id))) freshAt ??= performance.now();
  });
});
// Marks this load of the page: a tab that was reloaded has lost it.
await page.goto(origin);
await page.evaluate(() => {
  globalThis.sameTab = true;
});

// What a browser sends for a page of another site, by its Host or its Origin.
const status = async (path, headers) => {
  const asked = request(new URL(path, origin), { headers }).end();
  const reply = await Promise.race([
    once(asked, "response").then(([response]) => response.statusCode),
    once(asked, "upgrade").then(([response, socket]) => {
      socket.destroy();
      return response.statusCode;
    }),
  ]);
  asked.destroy();
  return reply;
};
const upgrade = {
  connection: "Upgrade",
  "sec-websocket-key": "AAAAAAAAAAAAAAAAAAAAAA==",
  "sec-websocket-version": "13",
  upgrade: "websocket",
};

const commands = {
  async strangers() {
    const refused = [
      await status("/", { host: "example.org" }),
      await status("/ws", { ...upgrade, host: "example.org" }),
      await status("/ws", { ...upgrade, origin: "https://example.org" }),
    ];
    // The same connection from the console's own page is taken.
    const own = await status("/ws", { ...upgrade, origin });
    return refused.every((code) => code === 403) && own === 101;
  },
  async panels() {
    for (const panel of PANELS)
      await page
        .locator(panel)
        .first()
        .waitFor({ timeout: WAIT })
        .catch((error) => {
          console.log(
            `PANEL failed ${panel.replaceAll(/[^a-z-]+/gu, " ").trim()}: missing`
          );
          throw error;
        });
    await page.getByText("Pool ready").waitFor({ timeout: WAIT });
    const models = page.locator('[data-iii-ui="gateway"]');
    // Some panels are drawn before their figures are there, and keep their heading for the next read.
    const reading = models.getByText(
      /Replaying recent usage|Reading the|Reading…|Updating…/u
    );
    // Failed panels say so in an alert, planning in its text. Balances only say that there are none,
    // which a young pool may: the host's own reads tell those apart.
    const failed = models
      .getByRole("alert")
      .or(models.getByText(/Couldn.t|Sign in|extension crashed/u));
    await reading.first().waitFor({ state: "hidden", timeout: WAIT });
    await failed
      .first()
      .waitFor({ state: "hidden", timeout: WAIT })
      .catch(() => {});
    // Which one, in the page's own fixed words. A figure in them never reaches the log.
    for (const line of await failed.evaluateAll((all) =>
      all.map((element) => {
        const panel = element.closest("[data-gateway-team]");
        return `${panel?.dataset.gatewayTeam ?? "page"}: ${element.textContent.trim() || "no text"}`;
      })
    ))
      console.log(
        `PANEL failed ${line.replaceAll(/[^A-Za-z:.,’' -]+/gu, "#").slice(0, 160)}`
      );
    return (await failed.count()) === 0;
  },
  async pictures(name) {
    for (const colorScheme of ["light", "dark"])
      for (const [size, width] of [
        ["wide", 1440],
        ["phone", 390],
      ]) {
        await page.emulateMedia({ colorScheme });
        // The page scrolls inside its pane, so a pane as tall as the content shows all of it.
        await page.setViewportSize({ width, height: 1000 });
        const height = await page
          .locator(".gateway-ui-main")
          .evaluate((pane) => pane.scrollHeight);
        await page.setViewportSize({ width, height: height + 200 });
        await page.waitForLoadState("networkidle");
        await page.screenshot({
          animations: "disabled",
          path: `${folder}/${name}-${size}-${colorScheme}.png`,
        });
      }
    await page.setViewportSize({ width: 1440, height: 1000 });
    return true;
  },
  async mark() {
    marked = performance.now();
    freshAt = undefined;
    read.clear();
    return true;
  },
  async fresh() {
    const end = performance.now() + WAIT;
    while (freshAt === undefined) {
      if (performance.now() > end) return false;
      await delay(100);
    }
    return await page.evaluate(() => globalThis.sameTab === true);
  },
  async figure(text) {
    await page.getByText(text).first().waitFor({ timeout: WAIT });
    return await page.evaluate(() => globalThis.sameTab === true);
  },
};

console.log("BROWSER open ok");
for await (const line of createInterface({ input: process.stdin })) {
  const [command, ...rest] = line.split(" ");
  const started = performance.now();
  try {
    const passed = await commands[command](rest.join(" "));
    say(
      command,
      passed,
      // When the page had recovered, not when somebody asked.
      command === "fresh" && passed
        ? seconds(marked, freshAt)
        : seconds(started, performance.now())
    );
  } catch {
    await page.screenshot({ path: `${folder}/failed-${command}.png` });
    say(command, false);
  }
}
say("nothing-outside", outside.size === 0, [...outside].join(" "));
await browser.close();
