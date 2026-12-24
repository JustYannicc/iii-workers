// A text field with a list of known values under it: pick one, or type to find it. A text that is
// not in the list counts as it is, since a list can miss a new value. Base UI's Combobox in the
// look of shadcn's input and select; it is written here because adding shadcn's own to the
// generated files rewrites others of them.
import { Combobox } from "@base-ui/react/combobox";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "console-blocks/ui/input-group";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { useState } from "react";
import type { ComponentProps } from "react";

/** One known value: what the person reads, and what it stands for. */
export interface Choice {
  readonly label: string;
  /** What else it is known by, such as its country: found by these too, and not shown. */
  readonly names?: readonly string[];
  readonly value: string;
}

/** A text as it is compared: without case, accents or space around it. */
const plain = (text: string): string =>
  text.normalize("NFD").replaceAll(/\p{M}/gu, "").trim().toLowerCase();

/** Whether a choice is one of those a typed text looks for: it has every word of it somewhere. */
export const isFoundBy = (
  { label, names = [], value }: Choice,
  text: string
): boolean => {
  const known = plain([label, value, ...names].join(" "));
  return plain(text)
    .split(/\s+/u)
    .every((word) => known.includes(word));
};

/**
 * What a typed text means: the value of the choice it is or names, else the text itself. Another
 * name counts only where one choice alone has it. A value counts letter by letter: it may be an
 * address, and one with an accent is another address. So does a label that is the value itself.
 */
export const valueOf = (options: readonly Choice[], text: string): string => {
  const typed = plain(text);
  const asValue = text.trim().toLowerCase();
  const exact = options.find(
    ({ label, value }) =>
      value.toLowerCase() === asValue ||
      (plain(label) === typed && plain(value) !== typed)
  );
  if (exact !== undefined) {
    return exact.value;
  }
  const [named, another] = options.filter(({ names = [] }) =>
    names.some((name) => plain(name) === typed)
  );
  return named === undefined || another !== undefined ? text : named.value;
};

export const ChoiceInput = ({
  options,
  value,
  onChange,
  ...input
}: Omit<ComponentProps<"input">, "onChange" | "value"> & {
  readonly options: readonly Choice[];
  /** A choice's value, or the text as typed. */
  readonly value: string;
  readonly onChange: (value: string) => void;
}) => {
  // What is being typed, shown as typed: a value on the list takes its name only once the person
  // leaves the field, or they could not correct it.
  const [typed, setTyped] = useState<string>();
  const picked = options.find((each) => each.value === value) ?? null;
  return (
    <Combobox.Root
      filter={isFoundBy}
      inputValue={typed ?? picked?.label ?? value}
      items={options}
      onInputValueChange={(text, { reason }) => {
        // Leaving the field empties a text that is not in the list; what was typed stays here.
        if (reason === "input-change") {
          setTyped(text);
          onChange(valueOf(options, text));
        }
      }}
      onValueChange={(next: Choice | null, details) => {
        if (details.reason === "escape-key") {
          // It would clear the field; the sheet around it closes instead.
          details.allowPropagation();
          return;
        }
        if (next !== null) {
          setTyped(undefined);
          onChange(next.value);
        }
      }}
      value={picked}
    >
      <InputGroup>
        <Combobox.Input
          onBlur={() => {
            setTyped(undefined);
          }}
          render={<InputGroupInput {...input} />}
        />
        <InputGroupAddon align="inline-end">
          <Combobox.Trigger
            render={
              <InputGroupButton
                aria-label="Show the list"
                size="icon-xs"
                variant="ghost"
              />
            }
          >
            <ChevronDownIcon aria-hidden className="size-4" />
          </Combobox.Trigger>
        </InputGroupAddon>
      </InputGroup>
      <Combobox.Portal>
        <Combobox.Positioner className="isolate z-50" sideOffset={4}>
          <Combobox.Popup className="bg-popover text-popover-foreground ring-foreground/10 max-h-[min(18rem,var(--available-height))] w-(--anchor-width) overflow-y-auto overscroll-contain rounded-lg p-1 text-sm shadow-md ring-1">
            <Combobox.Empty className="text-muted-foreground px-1.5 py-1 empty:hidden">
              Not in the list. It is used as typed.
            </Combobox.Empty>
            <Combobox.List>
              {(option: Choice) => (
                <Combobox.Item
                  className="data-highlighted:bg-accent data-highlighted:text-accent-foreground relative flex cursor-default items-center rounded-md py-1 pr-8 pl-1.5 outline-hidden select-none"
                  key={option.value}
                  value={option}
                >
                  {option.label}
                  <Combobox.ItemIndicator className="absolute right-2">
                    <CheckIcon aria-hidden className="size-4" />
                  </Combobox.ItemIndicator>
                </Combobox.Item>
              )}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
};
