// One app: its diagrams, what starts it, what it can do, what it announces, and its instructions.
// A part the app has nothing of is not shown.
import {
  BlockMessage,
  BlockStateProvider,
  BlockStateRows,
} from "console-blocks/blocks/block-state";
import { Badge } from "console-blocks/ui/badge";
import { Button, buttonVariants } from "console-blocks/ui/button";
import { Card, CardContent } from "console-blocks/ui/card";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { failureOf } from "iii-effect-ui";
import { useAtomRefresh, useAtomSet, useAtomValue } from "iii-effect-ui/react";
import { ArrowLeft, CircleAlert, Settings } from "lucide-react";

import { AppNotFound } from "../../src/page-contracts.ts";
import type { App } from "../../src/shapes.ts";
import { AppIcon } from "./app-icon.tsx";
import { DiagramView } from "./diagram/diagram-view.tsx";
import { EventsPart, ToolsPart } from "./offers-part.tsx";
import { Part } from "./part.tsx";
import { RunsPart } from "./runs-part.tsx";
import type { OpenChat } from "./runs-part.tsx";
import { SavedControls } from "./saved-controls.tsx";
import { timeOf } from "./say.ts";
import { StartsPart } from "./starts-part.tsx";
import { appView, left, names, opened, saved } from "./state.ts";

const settingsHref = (id: string) =>
  ["#/configuration/workers", encodeURIComponent(id)].join("/");

/**
 * An app opened on the person's click, which took the button they were on away. Once per app: a
 * function made anew on every render would take the focus back each time something is read again.
 */
const takeFocus = (heading: HTMLElement | null) => {
  heading?.focus({ preventScroll: true });
  heading?.closest("[data-page-scroll]")?.scrollTo({ top: 0 });
};

const Heading = ({ app }: { readonly app: App }) => (
  <div className="flex items-start gap-3 px-1">
    <span className="mt-0.5 shrink-0">
      <AppIcon app={app} size={32} />
    </span>
    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <h2
          className="text-xl font-medium break-words focus:outline-none"
          ref={takeFocus}
          tabIndex={-1}
        >
          {app.title}
        </h2>
        {app.kind === "automation" ? (
          <Badge variant="secondary">Automation</Badge>
        ) : null}
        {app.part_of_iii ? <Badge variant="outline">Part of iii</Badge> : null}
      </div>
      {app.description === "" ? null : (
        <p className="text-muted-foreground text-sm text-pretty">
          {app.description}
        </p>
      )}
      {app.connected_since === undefined ? null : (
        <p className="text-muted-foreground text-xs">
          Running since {timeOf(app.connected_since)}
        </p>
      )}
      {app.settings_id === undefined ? null : (
        <a
          className={buttonVariants({
            className: "mt-1 w-fit",
            size: "sm",
            variant: "outline",
          })}
          href={settingsHref(app.settings_id)}
        >
          <Settings aria-hidden data-icon="inline-start" />
          Settings
        </a>
      )}
    </div>
  </div>
);

const Whole = ({
  app,
  openChat,
}: {
  readonly app: App;
  readonly openChat: OpenChat;
}) => {
  const row = useAtomValue(saved).get(app.app);
  const known = useAtomValue(names);
  const setOpened = useAtomSet(opened);
  return (
    <>
      <Heading app={app} key={app.app} />
      {row === undefined ? null : <SavedControls row={row} />}
      {app.diagrams.map(({ diagram, title }) => (
        <Part key={title} title={title}>
          <DiagramView
            canOpen={(name) => name !== app.app && known.has(name)}
            diagram={diagram}
            label={title}
            onOpen={setOpened}
          />
        </Part>
      ))}
      {row === undefined ? null : <RunsPart id={row.id} openChat={openChat} />}
      <StartsPart starts={app.starts} />
      <ToolsPart tools={app.tools} />
      <EventsPart events={app.events} />
      {app.instructions === undefined ? null : (
        <Part title="Instructions for agents">
          <details>
            <summary className="focus-visible:ring-ring w-fit cursor-pointer rounded-sm text-sm focus-visible:ring-2 focus-visible:outline-none">
              Read them
            </summary>
            <pre className="mt-3 font-mono text-xs break-words whitespace-pre-wrap">
              {app.instructions}
            </pre>
          </details>
        </Part>
      )}
    </>
  );
};

const Reading = ({
  name,
  openChat,
}: {
  readonly name: string;
  readonly openChat: OpenChat;
}) => {
  const result = useAtomValue(appView(name));
  const refresh = useAtomRefresh(appView(name));
  const failure = AsyncResult.isFailure(result) ? failureOf(result) : undefined;
  if (failure instanceof AppNotFound) {
    return (
      <BlockMessage
        description="It may be starting again. It shows here as soon as it is back."
        icon={<CircleAlert />}
        title="This app is not running"
      />
    );
  }
  const app = Option.getOrUndefined(AsyncResult.value(result));
  if (app !== undefined) {
    return <Whole app={app} openChat={openChat} />;
  }
  return AsyncResult.isFailure(result) ? (
    <BlockMessage
      action={
        <Button onClick={refresh} variant="outline">
          Try again
        </Button>
      }
      description="iii did not answer."
      icon={<CircleAlert />}
      title="This app could not be read"
      tone="error"
    />
  ) : (
    <Card>
      <CardContent>
        <BlockStateProvider state="loading">
          <BlockStateRows rows={5} />
        </BlockStateProvider>
      </CardContent>
    </Card>
  );
};

export const AppView = ({
  name,
  openChat,
}: {
  readonly name: string;
  readonly openChat: OpenChat;
}) => {
  const setOpened = useAtomSet(opened);
  const setLeft = useAtomSet(left);
  return (
    <>
      <Button
        className="w-fit"
        onClick={() => {
          setLeft(name);
          setOpened(undefined);
        }}
        size="sm"
        variant="ghost"
      >
        <ArrowLeft aria-hidden data-icon="inline-start" />
        All apps
      </Button>
      <Reading name={name} openChat={openChat} />
    </>
  );
};
