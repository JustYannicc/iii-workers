// How a part of an app's view is drawn: a card of entries, each with a title, a sentence and its
// function's id as small print; and another app by its title.
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "console-blocks/ui/card";
import { useAtomSet, useAtomValue } from "iii-effect-ui/react";
import type { ReactNode } from "react";

import type { AppRef } from "../../src/shapes.ts";
import { names, opened } from "./state.ts";

export const Part = ({
  children,
  description,
  title,
}: {
  readonly children: ReactNode;
  readonly description?: string;
  readonly title: string;
}) => (
  <Card>
    <CardHeader>
      <CardTitle>
        <h3>{title}</h3>
      </CardTitle>
      {description === undefined ? null : (
        <CardDescription>{description}</CardDescription>
      )}
    </CardHeader>
    <CardContent>{children}</CardContent>
  </Card>
);

/** One thing of a part: its title, a sentence, and the function's id as small print. */
export const Entry = ({
  aside,
  children,
  id,
  text,
  title,
}: {
  readonly aside?: ReactNode;
  readonly children?: ReactNode;
  readonly id: string;
  readonly text: string;
  readonly title: string;
}) => (
  <li className="flex flex-col gap-0.5 py-2.5 text-sm">
    <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <span className="min-w-0 font-medium break-words">{title}</span>
      {aside}
    </span>
    {text === "" ? null : (
      <span className="text-muted-foreground text-pretty">{text}</span>
    )}
    {children}
    <span className="text-muted-foreground font-mono text-xs break-all">
      {id}
    </span>
  </li>
);

export const Entries = ({ children }: { readonly children: ReactNode }) => (
  <ul className="-my-2.5 flex flex-col divide-y">{children}</ul>
);

/** Another app by its title: a way to it when it is there. */
export const AppLink = ({ to }: { readonly to: AppRef }) => {
  const setOpened = useAtomSet(opened);
  return useAtomValue(names).has(to.app) ? (
    <button
      className="focus-visible:ring-ring rounded-sm underline underline-offset-4 focus-visible:ring-2 focus-visible:outline-none"
      onClick={() => {
        setOpened(to.app);
      }}
      type="button"
    >
      {to.title}
    </button>
  ) : (
    <span>{to.title}</span>
  );
};
