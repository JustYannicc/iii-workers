// The steps a person takes on LinkedIn's forms, as web-sessions runs them: go to the form, wait
// for it, fill it, save, and wait for LinkedIn to close it.
import type { Field, Step } from "web-sessions/site";

import { DIALOG, SUGGESTION } from "./pages.ts";

const css = (selector: string) => ({ css: selector });

export const go = (path: string): Step => ({ do: "go", path });

export const appears = (selector: string, ms: number): Step => ({
  do: "wait",
  target: css(selector),
  timeout_ms: ms,
});

export const goes = (selector: string, ms: number): Step => ({
  do: "wait",
  gone: true,
  target: css(selector),
  timeout_ms: ms,
});

export const click = (selector: string): Step => ({
  do: "click",
  target: css(selector),
});

export const fill = (selector: string, value: string): Step => ({
  do: "fill",
  target: css(selector),
  value,
});

export const choose = (selector: string, option: string): Step => ({
  do: "choose",
  option,
  target: css(selector),
});

/** A typeahead: type, then take LinkedIn's first suggestion. */
export const pick = (selector: string, value: string, ms: number): Step[] => [
  fill(selector, value),
  appears(SUGGESTION, ms),
  click(SUGGESTION),
];

/** Save the open form and wait for LinkedIn to close it; a form that stays open did not save. */
export const save = (ms: number): Step[] => [
  click(DIALOG.save),
  goes(DIALOG.open, ms),
];

/** Delete what the open form edits, confirming as LinkedIn asks. */
export const confirmDelete = (
  ms: number,
  control: string = DIALOG.delete
): Step[] => [
  click(control),
  appears(DIALOG.confirm, ms),
  click(DIALOG.confirm),
  goes(DIALOG.confirm, ms),
];

/** A form control's value as the page holds it. */
export const value = (selector: string): Field => ({
  attr: "value",
  css: selector,
});

/** A control's text. */
export const text = (selector: string): Field => ({ css: selector });

/** The preview web-sessions binds the write to, read just before the step that commits. */
export const preview = (
  as: string,
  fields: Readonly<Record<string, Field>>
): Step => ({ as, do: "preview", fields });

/** A month picker and a year picker, by the option values LinkedIn gives them (1–12, the year). */
export const date = (
  month: string,
  year: string,
  when: { readonly month?: number; readonly year: number }
): Step[] => [
  ...(when.month === undefined ? [] : [choose(month, String(when.month))]),
  choose(year, String(when.year)),
];
