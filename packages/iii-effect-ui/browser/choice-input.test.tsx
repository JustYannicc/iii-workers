// console-blocks' text field with a list, in Chrome: what the opened list shows, which a DOM without
// layout never opens.
import { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vitest";
import { page, userEvent } from "vitest/browser";

import { ChoiceInput } from "../../console-blocks/src/choice-input.tsx";

const PLACES = [
  {
    label: "Asia Pacific (Osaka) a-3",
    names: ["Osaka", "Japan"],
    value: "a-3",
  },
  {
    label: "Asia Pacific (Tokyo) a-1",
    names: ["Tokyo", "Japan"],
    value: "a-1",
  },
  {
    label: "Europe (Stockholm) e-1",
    names: ["Stockholm", "Sweden"],
    value: "e-1",
  },
];

const mount = () => {
  const sent: string[] = [];
  const Form = () => {
    const [value, setValue] = useState("");
    return (
      <>
        <ChoiceInput
          aria-label="Place"
          onChange={(next) => {
            sent.push(next);
            setValue(next);
          }}
          options={PLACES}
          value={value}
        />
        <button type="button">After</button>
      </>
    );
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(() => {
    root.unmount();
    container.remove();
  });
  flushSync(() => {
    root.render(<Form />);
  });
  return { field: page.getByRole("combobox", { name: "Place" }), sent };
};

const shows = async (...labels: string[]) => {
  await expect
    .poll(() =>
      page
        .getByRole("option")
        .elements()
        .map((option) => option.textContent)
    )
    .toEqual(labels);
};

const ALL = PLACES.map(({ label }) => label);

test("typing shows what another name finds, and the keys pick from it", async () => {
  const { field, sent } = mount();
  await userEvent.click(field);
  await shows(...ALL);
  await userEvent.type(field, "japan");
  await shows("Asia Pacific (Osaka) a-3", "Asia Pacific (Tokyo) a-1");
  await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}");
  await expect.element(field).toHaveValue("Asia Pacific (Tokyo) a-1");
  expect(sent.at(-1)).toBe("a-1");
});

test("a field with a choice in it shows the whole list when it is opened again", async () => {
  const { field, sent } = mount();
  await userEvent.type(field, "sweden");
  await shows("Europe (Stockholm) e-1");
  await userEvent.keyboard("{Tab}");
  await expect.element(field).toHaveValue("Europe (Stockholm) e-1");
  await shows();
  await userEvent.click(field);
  await shows(...ALL);
  expect(sent.at(-1)).toBe("e-1");
});

test("a text left half typed still shows what it finds when the field is opened again", async () => {
  const { field } = mount();
  await userEvent.type(field, "swed");
  await userEvent.keyboard("{Tab}");
  await shows();
  await userEvent.click(field);
  await shows("Europe (Stockholm) e-1");
});

test("a text the list does not have says so, and stays as typed", async () => {
  const { field, sent } = mount();
  await userEvent.type(field, "x-9");
  await expect.element(page.getByText(/^Not in the list\./u)).toBeVisible();
  await shows();
  await userEvent.keyboard("{Tab}");
  await expect.element(field).toHaveValue("x-9");
  expect(sent.at(-1)).toBe("x-9");
});
