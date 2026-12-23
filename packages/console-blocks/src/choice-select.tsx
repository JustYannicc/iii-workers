// A dropdown of known choices with a field to type in, and under them one entry that adds another.
// Base UI's Combobox in the look of shadcn's select.
import { Combobox } from "@base-ui/react/combobox";
import { CheckIcon, ChevronsUpDownIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

export interface SelectChoice {
  readonly value: string;
  readonly label: string;
  /** A second line that tells it apart. */
  readonly about?: string;
}

/** From this many choices on, the list has a field to type in. */
const TYPE_FROM = 6;

export const ChoiceSelect = ({
  add,
  id,
  label,
  onAdd,
  onChange,
  options,
  value,
}: {
  /** What the last entry says, such as "Add OAuth app". */
  readonly add?: string;
  readonly id?: string;
  readonly label: string;
  readonly onAdd?: () => void;
  readonly onChange: (value: string) => void;
  readonly options: readonly SelectChoice[];
  readonly value: string | undefined;
}) => {
  const [open, setOpen] = useState(false);
  const hasField = options.length >= TYPE_FROM;
  const picked = options.find((each) => each.value === value) ?? null;
  return (
    <Combobox.Root
      // What is typed into a field nobody sees hides nothing.
      {...(hasField ? {} : { filter: null })}
      items={options}
      onOpenChange={setOpen}
      onValueChange={(next: SelectChoice | null) => {
        if (next !== null) {
          onChange(next.value);
        }
      }}
      open={open}
      value={picked}
    >
      <Combobox.Trigger
        aria-label={label}
        className="border-input dark:bg-input/30 hover:bg-muted focus-visible:border-ring focus-visible:ring-ring/50 flex h-9 w-full min-w-0 items-center justify-between gap-2 rounded-lg border bg-transparent px-2.5 text-left text-sm outline-none focus-visible:ring-3"
        id={id}
      >
        <span className="truncate">{picked?.label ?? "Choose"}</span>
        <ChevronsUpDownIcon
          aria-hidden
          className="text-muted-foreground size-4 shrink-0"
        />
      </Combobox.Trigger>
      <Combobox.Portal>
        <Combobox.Positioner className="isolate z-50" sideOffset={4}>
          <Combobox.Popup
            aria-label={label}
            className="bg-popover text-popover-foreground ring-foreground/10 flex max-h-[min(20rem,var(--available-height))] w-(--anchor-width) flex-col overflow-hidden rounded-lg text-sm shadow-md ring-1 outline-none"
          >
            {/* The arrow keys go through the field, so a short list has it too, out of sight. */}
            <Combobox.Input
              aria-label={hasField ? "Find in the list" : label}
              className={
                hasField
                  ? "placeholder:text-muted-foreground border-b bg-transparent px-2.5 py-2 text-sm outline-none"
                  : "sr-only"
              }
              inputMode={hasField ? undefined : "none"}
              // Out of sight, it is there for the arrow keys alone: a letter would drop the choice.
              onKeyDown={(event) => {
                const types =
                  event.key.length === 1 && !event.ctrlKey && !event.metaKey;
                if (!hasField && types) {
                  event.preventDefault();
                }
              }}
              placeholder={hasField ? "Type to find" : undefined}
            />
            {hasField && (
              <Combobox.Empty className="text-muted-foreground px-2.5 py-2 empty:hidden">
                Nothing with that name.
              </Combobox.Empty>
            )}
            <Combobox.List className="min-h-0 overflow-y-auto overscroll-contain p-1 empty:hidden">
              {(option: SelectChoice) => (
                <Combobox.Item
                  className="data-highlighted:bg-accent relative flex cursor-default flex-col rounded-md py-1.5 pr-8 pl-2 outline-hidden select-none"
                  key={option.value}
                  value={option}
                >
                  <span className="truncate">{option.label}</span>
                  {option.about !== undefined && (
                    <span className="text-muted-foreground truncate text-xs">
                      {option.about}
                    </span>
                  )}
                  <Combobox.ItemIndicator className="absolute top-2 right-2">
                    <CheckIcon aria-hidden className="size-4" />
                  </Combobox.ItemIndicator>
                </Combobox.Item>
              )}
            </Combobox.List>
            {add !== undefined && (
              <div className="border-t p-1">
                <button
                  className="hover:bg-accent focus-visible:bg-accent flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none"
                  onClick={() => {
                    setOpen(false);
                    onAdd?.();
                  }}
                  type="button"
                >
                  <PlusIcon aria-hidden className="size-4" />
                  {add}
                </button>
              </div>
            )}
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
};
