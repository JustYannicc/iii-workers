// @vitest-environment happy-dom
// A field with a known list: a choice sends its value, and one the list does not have is sent as
// typed. The list itself opens only in a real browser.
import assert from "node:assert/strict";

import { isFoundBy, valueOf } from "console-blocks/choice-input";
import type { Choice } from "console-blocks/choice-input";
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import { IDENTITY_CENTER_REGIONS } from "../../src/identity-center-regions.ts";
import { SiteChoice } from "../../ui/src/site-choice.tsx";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const mount = (options?: readonly Choice[]) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const sent: string[] = [];
  const Form = () => {
    const [value, setValue] = useState("");
    return createElement(SiteChoice, {
      id: "place",
      label: "Region",
      onChange: (next) => {
        sent.push(next);
        setValue(next);
      },
      options,
      value,
    });
  };
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  act(() => {
    root.render(createElement(Form));
  });
  const field = container.querySelector("input");
  assert.ok(field);
  const type = async (text: string) => {
    const native = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    );
    await act(async () => {
      field.focus();
      field.click();
      await Promise.resolve();
    });
    await act(async () => {
      native?.set?.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });
  };
  return { field, sent, type };
};

test("a choice, by its name, sends its value and shows its name", async () => {
  const { field, sent, type } = mount(IDENTITY_CENTER_REGIONS);
  assert.equal(field.getAttribute("role"), "combobox");
  await type("europe (paris) eu-west-3");
  assert.equal(sent.at(-1), "eu-west-3");
  await act(async () => {
    field.blur();
    await Promise.resolve();
  });
  assert.equal(field.value, "Europe (Paris) eu-west-3");
});

test("every region is found by its place, its code and its country, however it is written", () => {
  assert.ok(IDENTITY_CENTER_REGIONS.length > 30);
  for (const region of IDENTITY_CENTER_REGIONS) {
    const { label, names, value } = region;
    const [place = "", country = ""] = names;
    // As AWS writes it, with its code.
    assert.match(label, /^[A-Z][\w ]+ \([^()]+\) [a-z]{2}-[a-z]+-\d$/u);
    assert.ok(label.endsWith(`(${place}) ${value}`), label);
    assert.ok(country.length > 2, label);
    for (const text of [place, value, country, label]) {
      const typed = [
        text,
        text.toUpperCase(),
        ` ${text.toLowerCase()} `,
        text.slice(0, 3),
        text.normalize("NFD").replaceAll(/\p{M}/gu, ""),
      ];
      for (const each of typed) {
        assert.ok(isFoundBy(region, each), `${label} by ${each}`);
      }
    }
    assert.equal(isFoundBy(region, "nowhere"), false);
  }
});

test("a place or a country typed whole is its region, where it is the only one", () => {
  for (const { names, value } of IDENTITY_CENTER_REGIONS) {
    for (const name of names) {
      const same = IDENTITY_CENTER_REGIONS.filter((each) =>
        each.names.includes(name)
      );
      assert.equal(
        valueOf(IDENTITY_CENTER_REGIONS, name.toLowerCase()),
        same.length === 1 ? value : name.toLowerCase(),
        name
      );
    }
  }
});

const found = (text: string) =>
  IDENTITY_CENTER_REGIONS.filter((region) => isFoundBy(region, text)).map(
    ({ value }) => value
  );

test("a short name finds what the country's own does", () => {
  assert.deepEqual(found("uk"), ["eu-west-2"]);
  assert.deepEqual(found("korea"), ["ap-northeast-2"]);
  assert.deepEqual(found("usa"), found("united states"));
  assert.equal(found("usa").length, 4);
  assert.equal(valueOf(IDENTITY_CENTER_REGIONS, "UK"), "eu-west-2");
  assert.equal(valueOf(IDENTITY_CENTER_REGIONS, "Korea"), "ap-northeast-2");
});

test("an address is taken letter by letter: one with an accent is another address", () => {
  const options = [{ label: "Example (example.com)", value: "example.com" }];
  assert.equal(valueOf(options, " Example.com "), "example.com");
  assert.equal(valueOf(options, "exämple.com"), "exämple.com");
  assert.equal(valueOf(options, "éxample (example.com)"), "example.com");
  const bare = [{ label: "example.com", value: "example.com" }];
  assert.equal(valueOf(bare, "Example.com"), "example.com");
  assert.equal(valueOf(bare, "exämple.com"), "exämple.com");
});

test("a country typed and left becomes its region in the field", async () => {
  const { field, sent, type } = mount(IDENTITY_CENTER_REGIONS);
  await type("sweden");
  assert.equal(sent.at(-1), "eu-north-1");
  assert.equal(field.value, "sweden");
  await act(async () => {
    field.blur();
    await Promise.resolve();
  });
  assert.equal(field.value, "Europe (Stockholm) eu-north-1");
});

test("the region itself, typed, and one the list does not have are sent as they are", async () => {
  const { field, sent, type } = mount(IDENTITY_CENTER_REGIONS);
  await type("us-east-1");
  assert.equal(sent.at(-1), "us-east-1");
  // Still as typed, so it can be corrected; its name comes on leaving the field.
  assert.equal(field.value, "us-east-1");
  await type("xx-north-9");
  await act(async () => {
    field.blur();
    await Promise.resolve();
  });
  assert.equal(sent.at(-1), "xx-north-9");
  assert.equal(field.value, "xx-north-9");
});

test("without a list it is a plain text field", async () => {
  const { field, sent, type } = mount();
  assert.equal(field.getAttribute("role"), null);
  await type("git.example.com");
  assert.equal(sent.at(-1), "git.example.com");
});
