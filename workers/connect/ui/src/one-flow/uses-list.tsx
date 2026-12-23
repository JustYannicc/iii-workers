// What an account may be used for, each with a tick the person can take out and what to know of it.
import { useId } from "react";

import type { Use } from "./service.ts";

const UseLine = ({
  checked,
  onChange,
  use: { about, fixed, id: value, name },
}: {
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly use: Use;
}) => {
  const id = useId();
  return (
    <li className="hover:bg-accent flex items-start gap-2.5 rounded-md px-2 py-1.5">
      <input
        aria-describedby={about === undefined ? undefined : `${id}-about`}
        checked={checked}
        className="accent-primary mt-0.5 size-4 shrink-0"
        disabled={fixed !== undefined}
        id={id}
        onChange={(event) => {
          onChange(event.currentTarget.checked);
        }}
        type="checkbox"
        value={value}
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <label htmlFor={id}>{name}</label>
        {about !== undefined && (
          <span
            className="text-muted-foreground text-xs text-pretty"
            id={`${id}-about`}
          >
            {about}
          </span>
        )}
      </span>
    </li>
  );
};

export const UsesList = ({
  leftOut,
  onChange,
  uses,
}: {
  readonly leftOut: readonly string[];
  readonly onChange: (leftOut: readonly string[]) => void;
  readonly uses: readonly Use[];
}) => (
  <ul className="flex flex-col">
    {uses.map((use) => (
      <UseLine
        checked={
          use.fixed === undefined
            ? !leftOut.includes(use.id)
            : use.fixed === "on"
        }
        key={use.id}
        onChange={(checked) => {
          onChange(
            checked
              ? leftOut.filter((each) => each !== use.id)
              : [...leftOut, use.id]
          );
        }}
        use={use}
      />
    ))}
  </ul>
);
