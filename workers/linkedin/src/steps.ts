// The steps a person takes on LinkedIn's forms, as web-sessions runs them: go to the form, wait
// for it, fill it, read it right before Save, save, and wait for LinkedIn to close it.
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

export const click = (
  selector: string
): Extract<Step, { readonly do: "click" }> => ({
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

/** The click that saves the open form, and the wait for LinkedIn to close it after. */
export const save = (ms: number) => ({
  after: [goes(DIALOG.open, ms)],
  commit: click(DIALOG.save),
});

/**
 * Deleting what the open form edits: Delete opens LinkedIn's confirmation, which only asks; its
 * button is what deletes, and the wait for it to close comes after.
 */
export const confirmDelete = (ms: number) => ({
  after: [goes(DIALOG.confirm, ms)],
  commit: click(DIALOG.confirm),
  prepare: [click(DIALOG.delete), appears(DIALOG.confirm, ms)],
});

/** A form control's value as the page was sent it: what an entry is before anything is typed. */
export const value = (selector: string): Field => ({
  attr: "value",
  css: selector,
});

/** A field's value now, typed or picked: what Save sends. */
export const typed = (selector: string): Field => ({
  css: selector,
  prop: "value",
});

/** Whether a box, switch or radio button is on now: what Save sends. */
export const on = (selector: string): Field => ({
  css: selector,
  prop: "checked",
});

/** A month picker and a year picker, by the option values LinkedIn gives them (1–12, the year). */
export const date = (
  month: string,
  year: string,
  when: { readonly month?: number; readonly year: number }
): Step[] => [
  ...(when.month === undefined ? [] : [choose(month, String(when.month))]),
  choose(year, String(when.year)),
];

/** Fields read right before Save, and what each must read: the call's own words. */
export interface Shown {
  readonly reads: Readonly<Record<string, Field>>;
  readonly shows: Readonly<Record<string, string>>;
}

/** One field read right before Save, typed or picked, which must read `want`. */
export const shown = (
  name: string,
  field: Field,
  want: string | undefined
): Shown =>
  want === undefined
    ? { reads: {}, shows: {} }
    : { reads: { [name]: field }, shows: { [name]: want } };

/** Several, as one. */
export const allShown = (parts: readonly Shown[]): Shown => ({
  reads: Object.fromEntries(parts.flatMap((p) => Object.entries(p.reads))),
  shows: Object.fromEntries(parts.flatMap((p) => Object.entries(p.shows))),
});

/**
 * What the pickers read once chosen, and what they must read: the month and the year as the
 * call gives them, which are LinkedIn's option values.
 */
export const dateShown = (
  name: string,
  month: string,
  year: string,
  when: { readonly month?: number; readonly year: number } | undefined
): Shown =>
  allShown([
    shown(
      `${name}_month`,
      typed(month),
      when?.month === undefined ? undefined : String(when.month)
    ),
    shown(
      `${name}_year`,
      typed(year),
      when === undefined ? undefined : String(when.year)
    ),
  ]);
