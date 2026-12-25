// Every app: automations, then apps, then the parts of iii folded away.
import {
  BlockMessage,
  BlockStateProvider,
  BlockStateRows,
} from "console-blocks/blocks/block-state";
import { Badge } from "console-blocks/ui/badge";
import { Button } from "console-blocks/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "console-blocks/ui/card";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "console-blocks/ui/input-group";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useAtom, useAtomRefresh, useAtomValue } from "iii-effect-ui/react";
import { ChevronDown, ChevronRight, CircleAlert, Search } from "lucide-react";
import type { ReactNode } from "react";

import type { AppSummary } from "../../src/shapes.ts";
import { AppIcon } from "./app-icon.tsx";
import { countsOf, lastRunOf, noneYet } from "./say.ts";
import {
  apps,
  canBuild,
  groups,
  isLacking,
  left,
  opened,
  saved,
  search,
  unfolded,
} from "./state.ts";

/** The row of the app that was just left, once: the same function on every render runs only once. */
const takeFocus = (row: HTMLElement | null) => {
  row?.focus();
};

const Row = ({ app }: { readonly app: AppSummary }) => {
  const [, setOpened] = useAtom(opened);
  const [last, setLast] = useAtom(left);
  const isAutomation = app.kind === "automation" && app.on !== undefined;
  const line = isAutomation ? lastRunOf(app) : countsOf(app);
  const wasPaused =
    useAtomValue(saved).get(app.app)?.stoppedBecause !== undefined;
  return (
    <li>
      <button
        className="hover:bg-muted focus-visible:ring-ring flex w-full items-start gap-3 rounded-lg p-2 text-left focus-visible:ring-2 focus-visible:outline-none"
        onClick={() => {
          setLast(undefined);
          setOpened(app.app);
        }}
        ref={last === app.app ? takeFocus : undefined}
        type="button"
      >
        <span className="mt-0.5 shrink-0">
          <AppIcon app={app} size={20} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
            <span className="min-w-0 break-words">{app.title}</span>
            {app.on === false ? (
              <Badge variant={wasPaused ? "destructive" : "secondary"}>
                {wasPaused ? "Paused" : "Off"}
              </Badge>
            ) : null}
          </span>
          {app.description === "" ? null : (
            <span className="text-muted-foreground line-clamp-2 text-sm">
              {app.description}
            </span>
          )}
          {line === "" ? null : (
            <span className="text-muted-foreground line-clamp-2 text-xs break-words">
              {line}
            </span>
          )}
        </span>
        <ChevronRight
          aria-hidden
          className="text-muted-foreground mt-0.5 shrink-0"
          size={16}
        />
      </button>
    </li>
  );
};

const Group = ({
  action,
  children,
  list,
  title,
}: {
  readonly action?: ReactNode;
  readonly children?: ReactNode;
  readonly list: readonly AppSummary[];
  readonly title: string;
}) => (
  <Card>
    <CardHeader>
      <CardTitle>
        <h2>{title}</h2>
      </CardTitle>
      <CardAction className="flex items-center gap-2">
        <Badge variant="secondary">{list.length}</Badge>
        {action}
      </CardAction>
    </CardHeader>
    {children ?? (
      <CardContent>
        <ul className="-mx-2 flex flex-col">
          {list.map((app) => (
            <Row app={app} key={app.app} />
          ))}
        </ul>
      </CardContent>
    )}
  </Card>
);

/** How to get a first automation. */
const NoneYet = () => (
  <Card>
    <CardHeader>
      <CardTitle>
        <h2>Automations</h2>
      </CardTitle>
    </CardHeader>
    <CardContent className="text-muted-foreground text-sm text-pretty">
      {noneYet(useAtomValue(canBuild))}
    </CardContent>
  </Card>
);

/** The automations, or how to get a first one; a search that finds none says nothing here. */
const Automations = ({
  isSearching,
  list,
}: {
  readonly isSearching: boolean;
  readonly list: readonly AppSummary[];
}) => {
  const lacks = useAtomValue(isLacking);
  if (list.length > 0) {
    return <Group list={list} title="Automations" />;
  }
  return lacks || isSearching ? null : <NoneYet />;
};

/** The parts of iii: folded until asked for, or until a search finds one. */
const PartsOfIii = ({
  isSearching,
  list,
}: {
  readonly isSearching: boolean;
  readonly list: readonly AppSummary[];
}) => {
  const [isUnfolded, setUnfolded] = useAtom(unfolded);
  if (isSearching) {
    return <Group list={list} title="Part of iii" />;
  }
  const toggle = (
    <Button
      aria-expanded={isUnfolded}
      onClick={() => {
        setUnfolded(!isUnfolded);
      }}
      size="sm"
      variant="ghost"
    >
      {isUnfolded ? "Hide" : "Show"}
      <span className="sr-only"> the parts of iii</span>
      {isUnfolded ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
    </Button>
  );
  return isUnfolded ? (
    <Group action={toggle} list={list} title="Part of iii" />
  ) : (
    <Group action={toggle} list={list} title="Part of iii">
      <CardContent className="text-muted-foreground text-sm">
        What your apps run on.
      </CardContent>
    </Group>
  );
};

const Results = () => {
  const result = useAtomValue(groups);
  const refresh = useAtomRefresh(apps);
  const [typed] = useAtom(search);
  const shown = Option.getOrUndefined(AsyncResult.value(result));
  if (shown === undefined) {
    return AsyncResult.isFailure(result) ? (
      <BlockMessage
        action={
          <Button onClick={refresh} variant="outline">
            Try again
          </Button>
        }
        description="iii did not answer."
        icon={<CircleAlert />}
        title="Your apps could not be read"
        tone="error"
      />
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
  const { apps: own, automations, partsOfIii } = shown;
  const isSearching = typed.trim() !== "";
  if (own.length + automations.length + partsOfIii.length === 0) {
    return (
      <p className="text-muted-foreground px-1 text-sm">
        No app matches “{typed.trim()}”.
      </p>
    );
  }
  return (
    <>
      <Automations isSearching={isSearching} list={automations} />
      {own.length === 0 ? null : <Group list={own} title="Apps" />}
      {partsOfIii.length === 0 ? null : (
        <PartsOfIii isSearching={isSearching} list={partsOfIii} />
      )}
    </>
  );
};

export const AppList = () => {
  const [typed, setTyped] = useAtom(search);
  const [, setLast] = useAtom(left);
  return (
    <>
      <InputGroup>
        <InputGroupAddon>
          <Search aria-hidden size={16} />
        </InputGroupAddon>
        <InputGroupInput
          aria-label="Search apps"
          autoComplete="off"
          onChange={(event) => {
            // A row that comes back with the search does not take the focus from it.
            setLast(undefined);
            setTyped(event.target.value);
          }}
          placeholder="Search apps"
          type="search"
          value={typed}
        />
      </InputGroup>
      <Results />
    </>
  );
};
