// The map: a chain per egress route, from the accounts to the exit nodes, then the apps that take none.
import {
  BlockMessage,
  BlockStateProvider,
  BlockStateRows,
} from "console-blocks/blocks/block-state";
import { Button } from "console-blocks/ui/button";
import { Card, CardContent } from "console-blocks/ui/card";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useAtomRefresh, useAtomSet, useAtomValue } from "iii-effect-ui/react";
import { CircleAlert, Waypoints } from "lucide-react";

import type { LeavingApp, TitledDiagram } from "../../src/shapes.ts";
import { AppIcon } from "./app-icon.tsx";
import { DiagramView } from "./diagram/diagram-view.tsx";
import { drawn, lacks, mapRead } from "./map-state.ts";
import { Part } from "./part.tsx";
import { names, opened } from "./state.ts";

const NotRead = () => (
  <BlockMessage
    action={
      <Button onClick={useAtomRefresh(mapRead)} variant="outline">
        Try again
      </Button>
    }
    description="iii did not answer."
    icon={<CircleAlert />}
    title="The map could not be read"
    tone="error"
  />
);

/** Always in the page, so that a screen reader says what comes into it. */
const Lacks = () => {
  const missing = useAtomValue(lacks);
  const again = useAtomRefresh(mapRead);
  return (
    <output className="contents">
      {missing === undefined ? null : (
        <BlockMessage
          action={
            <Button onClick={again} variant="outline">
              Try again
            </Button>
          }
          description={`iii did not say ${missing}.`}
          icon={<CircleAlert />}
          title="Part of the map is missing"
          tone="error"
        />
      )}
    </output>
  );
};

/** Apps with the accounts they use, each in one line. */
const Apps = ({ list }: { readonly list: readonly LeavingApp[] }) => {
  const known = useAtomValue(names);
  // Without connect's answer nobody knows whether one has an account.
  const none =
    useAtomValue(drawn)?.unread.includes("accounts") === true
      ? null
      : "No account leaves this way";
  const setOpened = useAtomSet(opened);
  return (
    <ul className="grid gap-x-6 gap-y-3 @xl:grid-cols-2">
      {list.map(({ accounts, app, title }) => (
        <li className="flex min-w-0 items-start gap-3 text-sm" key={app}>
          <span className="mt-0.5 shrink-0">
            <AppIcon app={{ app, kind: "app", part_of_iii: false }} size={16} />
          </span>
          <span className="flex min-w-0 flex-col items-start">
            {known.has(app) ? (
              <Button
                className="h-auto p-0"
                onClick={() => {
                  setOpened(app);
                }}
                variant="link"
              >
                {title}
              </Button>
            ) : (
              <span className="font-medium break-words">{title}</span>
            )}
            <span className="text-muted-foreground break-words">
              {accounts.length === 0 ? none : accounts.join(", ")}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
};

const Whole = ({
  direct,
  nowhere,
  routes,
  unknown,
}: {
  readonly direct: readonly LeavingApp[];
  readonly nowhere: readonly LeavingApp[];
  readonly routes: readonly TitledDiagram[];
  readonly unknown: readonly LeavingApp[];
}) => {
  const known = useAtomValue(names);
  const setOpened = useAtomSet(opened);
  return (
    <>
      {routes.map(({ diagram, title }) => (
        <Part key={title} title={`Through ${title}`}>
          <DiagramView
            canOpen={(name) => known.has(name)}
            diagram={diagram}
            label={`From accounts to exit nodes, through ${title}`}
            onOpen={setOpened}
          />
        </Part>
      ))}
      {nowhere.length === 0 ? null : (
        <Part
          description="Set to a browser that is not available, so every call is refused."
          title="Nowhere"
        >
          <Apps list={nowhere} />
        </Part>
      )}
      {unknown.length === 0 ? null : (
        <Part
          description="Nobody said whether a route is set for these."
          title="Not known"
        >
          <Apps list={unknown} />
        </Part>
      )}
      {direct.length === 0 ? null : (
        <Part
          description="No route is set for these. Unless an app has a way out of its own, it leaves from where iii runs."
          title="Directly"
        >
          <Apps list={direct} />
        </Part>
      )}
    </>
  );
};

export const MapView = () => {
  const read = useAtomValue(mapRead);
  const map = useAtomValue(drawn);
  if (map === undefined) {
    return AsyncResult.isFailure(read) ? (
      <NotRead />
    ) : (
      <Card>
        <CardContent>
          <BlockStateProvider state="loading">
            <BlockStateRows rows={6} />
          </BlockStateProvider>
        </CardContent>
      </Card>
    );
  }
  const { direct, nowhere, routes, unknown, unread } = map;
  const isEmpty =
    direct.length + nowhere.length + routes.length + unknown.length === 0;
  return (
    <>
      <p className="text-muted-foreground text-sm text-pretty">
        Where the traffic of your connected apps is set to leave, and for which
        accounts. It shows what is set, not where traffic went.
      </p>
      <Lacks />
      {isEmpty && unread.length === 0 ? (
        <BlockMessage
          description="Once an account is connected, the apps that use it stand here."
          icon={<Waypoints />}
          title="Nothing is connected yet"
        />
      ) : (
        <Whole
          direct={direct}
          nowhere={nowhere}
          routes={routes}
          unknown={unknown}
        />
      )}
    </>
  );
};
