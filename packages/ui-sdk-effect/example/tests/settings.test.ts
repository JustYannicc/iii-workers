import path from "node:path";

// The page as a browser runs it: Settings mounted by Effect UI's browser host into a document,
// with a registry the test holds too. Using a component changes its atom; setting an atom from
// outside changes the component.
import { createAgent } from "@ui-sdk/effect/agent";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as BrowserHost from "effect/ui/html/BrowserHost";
import { build } from "esbuild";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { digestAtom, frequencyAtom, Settings } from "../src/settings.ts";

// One bridge for the file: it has no destroy, and lists what earlier tests removed as offPage.
const agent = createAgent();
let registry: AtomRegistry.AtomRegistry;
let app: HTMLElement;
let unmount: () => Promise<void>;

beforeEach(async () => {
  registry = AtomRegistry.make();
  app = document.createElement("main");
  document.body.append(app);
  const fiber = Effect.runFork(
    Layer.launch(
      BrowserHost.mount(Settings, {}, app).pipe(
        Layer.provide(Layer.succeed(AtomRegistry.AtomRegistry, registry))
      )
    )
  );
  unmount = async () => {
    await Effect.runPromise(Fiber.interrupt(fiber));
  };
  await vi.waitFor(() => {
    expect(digestSwitch()).toBeTruthy();
  });
});

afterEach(async () => {
  await unmount();
  app.remove();
  registry.dispose();
});

const digestSwitch = () =>
  app.querySelector<HTMLElement>('[data-slot="switch"]');
const trigger = () =>
  app.querySelector<HTMLButtonElement>('[data-slot="select-trigger"]');
const output = () => app.querySelector("output")?.textContent;

it("starts from the atoms: the digest off, the frequency weekly and not choosable", () => {
  expect(digestSwitch()?.getAttribute("aria-checked")).toBe("false");
  expect(trigger()?.textContent).toBe("Weekly");
  expect(trigger()?.disabled).toBe(true);
  expect(output()).toBe("No digest.");
});

it("pressing the switch sets its atom, and the page follows the atom", async () => {
  digestSwitch()?.click();
  await vi.waitFor(() => {
    expect(registry.get(digestAtom)).toBe(true);
  });
  await vi.waitFor(() => {
    expect(digestSwitch()?.getAttribute("aria-checked")).toBe("true");
  });
  expect(trigger()?.disabled).toBe(false);
  expect(output()).toBe("A weekly digest is on.");
});

it("choosing an option sets the frequency atom", async () => {
  registry.set(digestAtom, true);
  await vi.waitFor(() => {
    expect(trigger()?.disabled).toBe(false);
  });
  trigger()?.click();
  const monthly = await vi.waitFor(() => {
    const option = [
      ...app.querySelectorAll<HTMLElement>('[data-slot="select-item"]'),
    ].find((item) => item.textContent === "Monthly");
    expect(option).toBeDefined();
    return option;
  });
  monthly?.click();
  await vi.waitFor(() => {
    expect(registry.get(frequencyAtom)).toBe("monthly");
  });
  await vi.waitFor(() => {
    expect(output()).toBe("A monthly digest is on.");
  });
  expect(trigger()?.textContent).toBe("Monthly");
});

it("an atom set from outside the page shows in its components", async () => {
  registry.set(digestAtom, true);
  registry.set(frequencyAtom, "daily");
  await vi.waitFor(() => {
    expect(output()).toBe("A daily digest is on.");
  });
  expect(digestSwitch()?.getAttribute("aria-checked")).toBe("true");
  expect(trigger()?.textContent).toBe("Daily");
});

it("an agent finds both settings by name and changes them, through the same atoms", async () => {
  const components = agent.snapshot().filter((entry) => entry.offPage !== true);
  for (const entry of components) {
    expect(
      entry.label,
      `${entry.component} ${entry.ref} has no name`
    ).toBeTruthy();
  }
  expect(components.map((entry) => entry.label)).toEqual([
    "Email digest",
    "Frequency",
  ]);
  const turnOn = await agent.act({
    steps: [{ ref: "Email digest", action: "setChecked", args: [true] }],
  });
  expect(turnOn.ok, turnOn.error?.message).toBe(true);
  await vi.waitFor(() => {
    expect(trigger()?.disabled).toBe(false);
  });
  const daily = await agent.act({
    steps: [{ ref: "Frequency", action: "setValue", args: ["Daily"] }],
  });
  expect(daily.ok, daily.error?.message).toBe(true);
  await vi.waitFor(() => {
    expect(registry.get(frequencyAtom)).toBe("daily");
  });
  expect(registry.get(digestAtom)).toBe(true);
});

it("the page bundles for a browser, styles included", async () => {
  const result = await build({
    entryPoints: [path.join(import.meta.dirname, "..", "src", "main.ts")],
    bundle: true,
    format: "esm",
    platform: "browser",
    outdir: "out",
    write: false,
  });
  const outputs = result.outputFiles.map((file) => path.basename(file.path));
  expect(outputs.toSorted()).toEqual(["main.css", "main.js"]);
});
