import type { PageRenderProps } from "@iii-dev/console-ui";
import { OptionSelect } from "console-blocks/blocks/option-select";
import { Tag } from "console-blocks/blocks/tag";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "console-blocks/ui/card";
import { Input } from "console-blocks/ui/input";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "console-blocks/ui/tabs";
import * as Schema from "effect/Schema";
import { useBroadcasting } from "iii-effect-ui/react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import type { Start } from "./actions.ts";
import { bring } from "./bring.ts";
import { holdsService } from "./ends-accounts.ts";
import { HoldsRow } from "./holds-row.tsx";
import type { Tab } from "./look.ts";
import type { McpServiceShown } from "./mcp-accounts.ts";
import type { Reach } from "./needs-you.tsx";
import { AppRow } from "./one-flow/app-row.tsx";
import type { ServiceRow } from "./service-list.ts";
import { searchServices } from "./service-search.ts";
import { keepSort, keptSort, placesOf, sorted, SORTS } from "./service-sort.ts";
import type { Places } from "./service-sort.ts";
import type { StepRow } from "./steps.ts";
import { useStreams } from "./streams.ts";
import type { ServiceEntry, SuiteRow } from "./suites.ts";
import { countsOf, servicesLine, tabsOf } from "./tally.ts";
import { UnservedRow } from "./unserved.tsx";

const TABS: readonly { readonly value: Tab; readonly label: string }[] = [
  { label: "All", value: "all" },
  { label: "Needs attention", value: "attention" },
  { label: "Connected", value: "connected" },
  { label: "Available", value: "available" },
];

/** What a tab with no suite under it says. */
const EMPTY_TAB: Readonly<Record<Tab, string>> = {
  all: "Nothing to connect yet.",
  attention: "Nothing needs you.",
  available: "Nothing available to connect here.",
  connected: "Nothing connected yet.",
};

const forWorker = Schema.is(Schema.Struct({ worker: Schema.String }));
/** A sign-in's tab that came back names its service (open-when-back.ts). */
const forService = Schema.is(Schema.Struct({ service: Schema.String }));

// A settings form identifies the worker, even when it offers several sign-ins under one suite.
export const targetRow = (
  event: PageRenderProps["panelContext"],
  rows: readonly ServiceRow[],
  services: readonly ServiceEntry[]
) => {
  const context = event?.context;
  if (event?.pageId !== "connect-accounts") {
    return;
  }
  if (forService(context)) {
    return rows.find(
      (row) =>
        row.mcp.some((service) => service.id === context.service) ||
        row.suites.some((suite) =>
          [suite, ...(suite.otherWays ?? [])].some((way) =>
            way.services.some((service) => service.id === context.service)
          )
        )
    );
  }
  if (!forWorker(context)) {
    return;
  }
  const { worker } = context;
  const targets = new Set([
    worker,
    ...services.flatMap((service) =>
      service.owner === worker ? [service.id] : []
    ),
  ]);
  return rows.find(
    (row) =>
      row.apps.some((app) => app.worker === worker) ||
      row.mcp.some((service) => targets.has(service.id)) ||
      row.steps.some((step) => step.worker === worker || step.id === worker) ||
      row.suites.some((suite) =>
        [suite, ...(suite.otherWays ?? [])].some(
          (way) =>
            targets.has(way.id) ||
            way.services.some((service) => targets.has(service.id))
        )
      )
  );
};

// ADE can deliver context while Settings hides the workspace or the pane is still inert.
// Focus once, when the browser can accept it, and cancel if the request changes.
const reveal = (element: HTMLLIElement, focused: () => void) => {
  const observer = new MutationObserver(() => {
    show();
  });
  const show = () => {
    observer.disconnect();
    const inactive = element.closest('[inert], [aria-hidden="true"]');
    if (inactive !== null) {
      observer.observe(inactive, { attributeFilter: ["inert", "aria-hidden"] });
      return;
    }
    element.focus({ preventScroll: true });
    bring(element, "center");
    focused();
  };
  show();
  return () => {
    observer.disconnect();
  };
};

/** The tabs' rows, with every row the list above them names under Needs attention too. */
const withAsking = (
  under: ReturnType<typeof tabsOf>,
  asks: (row: ServiceRow) => boolean
) => ({
  ...under,
  attention: under.all.filter(
    (row) => under.attention.includes(row) || asks(row)
  ),
});

const NOBODY: ReadonlySet<string> = new Set();

const movedService = (
  lastMcpStart: { id: string } | undefined,
  filtered: readonly ServiceRow[],
  listed: readonly ServiceRow[],
  services: readonly ServiceEntry[] | undefined
) =>
  // A blocked start can move its row out of the current tab. Keep the reason here,
  // without counting an unavailable service as available.
  lastMcpStart === undefined ||
  !filtered.some((row) =>
    row.mcp.some((entry) => entry.id === lastMcpStart.id)
  ) ||
  listed.some((row) => row.mcp.some((entry) => entry.id === lastMcpStart.id))
    ? undefined
    : services?.find(
        (entry) => entry.id === lastMcpStart.id && entry.takes === "mcp_client"
      );

export const Services = ({
  asking = NOBODY,
  panelContext,
  services,
  active,
  rows,
  settled = true,
  render,
  onStart,
  renderMcp,
  renderMcpProblems,
  renderNeeds,
  renderAfter,
  empty,
  renderStep,
}: {
  /** The services with an account that needs its person, ends soon, or has an end that can be done away with. */
  asking?: ReadonlySet<string>;
  panelContext?: PageRenderProps["panelContext"];
  services?: readonly ServiceEntry[];
  active?: ReadonlySet<string>;
  rows: readonly ServiceRow[];
  /** Whether every list the rows come from has answered: until then their order is not kept. */
  settled?: boolean;
  render: (suite: SuiteRow, start: Start, secondary: boolean) => ReactNode;
  onStart: Start;
  renderMcp: (service: McpServiceShown, onStart: () => () => void) => ReactNode;
  renderMcpProblems?: (visible: readonly ServiceRow[]) => ReactNode;
  /** What is above the services, which can take the person to a row of them. */
  renderNeeds?: (reach: Reach) => ReactNode;
  renderAfter?: (reach: Reach) => ReactNode;
  empty?: ReactNode;
  renderStep: (row: StepRow, secondary: boolean) => ReactNode;
}) => {
  const streams = useStreams();
  const [typed, setTyped] = useState({ streams, text: "" });
  const search = typed.streams === streams ? typed.text : "";
  const setSearch = (text: string) => {
    setTyped({ streams, text });
  };
  const [tab, setTab] = useState<Tab>("all");
  const [sort, setSort] = useState(keptSort);
  const [held, setHeld] = useState<Places>();
  const [lastMcpStart, setLastMcpStart] = useState<{ id: string }>();
  const startMcp = (id: string) => {
    // A late success belongs to that click, even if the same service was tried again.
    const attempt = { id };
    setLastMcpStart(attempt);
    return () => {
      setLastMcpStart((current) => (current === attempt ? undefined : current));
    };
  };
  // A new waiting account can change tabs. Keep Continue and Reopen where the person clicked.
  const [keep, setKeep] = useState<ReadonlyMap<string, string>>(new Map());
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const hold = useCallback((name: string, opened: boolean) => {
    setOpen((before) => {
      const after = new Set(before);
      if (opened) {
        after.add(name);
      } else {
        after.delete(name);
      }
      return after;
    });
  }, []);
  const [selected, setSelected] = useState<number>();
  const handled = useRef<number | undefined>(undefined);
  const destination = useRef<HTMLLIElement>(null);
  const target = targetRow(panelContext, rows, services ?? []);
  // The row the list above asked for, until it has the focus.
  const [wanted, setWanted] = useState<{
    readonly service: string;
    readonly next?: (() => void) | undefined;
  }>();
  const wantedRow =
    wanted &&
    rows.find(
      (row) =>
        holdsService(row, wanted.service) ||
        row.suites.some((suite) =>
          suite.services.some(({ id }) => id === wanted.service)
        )
    );
  const card = useId();
  // Counts the presses that lead to the list itself, on the Needs attention tab.
  const [toList, setToList] = useState(0);
  const openTab = (next: Tab) => {
    setKeep(new Map());
    setLastMcpStart(undefined);
    setTab(next);
  };
  const show: Reach["show"] = (service, next) => {
    openTab("all");
    setSearch("");
    setWanted({ next, service });
  };
  const reach: Reach = {
    handleMore: () => {
      openTab("attention");
      setSearch("");
      setToList((times) => times + 1);
    },
    show,
  };
  if (
    target !== undefined &&
    panelContext !== undefined &&
    selected !== panelContext.id
  ) {
    setSelected(panelContext.id);
    setWanted(undefined);
    setSearch("");
    openTab("all");
  }
  useEffect(() => {
    if (
      panelContext === undefined ||
      handled.current === panelContext.id ||
      target === undefined
    ) {
      return;
    }
    const element = destination.current;
    if (element === null) {
      return;
    }
    return reveal(element, () => {
      handled.current = panelContext.id;
    });
  }, [panelContext, target]);
  useEffect(() => {
    const element = destination.current;
    if (wanted === undefined || wantedRow === undefined || element === null) {
      return;
    }
    return reveal(element, () => {
      setWanted(undefined);
      wanted.next?.();
    });
  }, [wanted, wantedRow]);
  // Once the tab is drawn: before, the page may be too short to scroll that far.
  useEffect(() => {
    const list = document.querySelector(`#${card}`);
    if (toList === 0 || list === null) {
      return;
    }
    const chosen = list.querySelector<HTMLElement>(
      '[role="tab"][aria-selected="true"]'
    );
    chosen?.focus({ preventScroll: true });
    bring(list, "start");
  }, [card, toList]);
  const asks = (row: ServiceRow) =>
    [...asking].some((service) => holdsService(row, service));
  const renderRow = (row: SuiteRow, index: number): ReactNode =>
    render(
      row,
      (suite, action, way) => {
        if (suite.takes === "web" && tab !== "all") {
          setKeep((before) => new Map(before).set(suite.id, row.id));
        }
        onStart(suite, action, way);
      },
      index > 0
    );
  const live = useBroadcasting();
  const filtered = searchServices(rows, search, live);
  const places = placesOf(
    rows,
    sort,
    JSON.stringify([sort, tab, search, settled]),
    held,
    asks
  );
  if (places !== held) {
    setHeld(places);
  }
  const under = withAsking(
    tabsOf(
      filtered,
      tab,
      new Set(
        [...keep].flatMap(([id, parent]) =>
          active?.has(id) === true ? [parent] : []
        )
      ),
      open
    ),
    asks
  );
  const counts = countsOf(under);
  const moved = movedService(lastMcpStart, filtered, under[tab], services);
  const above = renderNeeds?.(reach);
  const below = renderAfter?.(reach);
  if (empty !== undefined) {
    return (
      <>
        {above}
        <>
          {empty}
          {renderMcpProblems?.([])}
        </>
        {below}
      </>
    );
  }
  return (
    <>
      {above}
      <Card id={card}>
        <CardHeader>
          <CardTitle>
            <h2>Services</h2>
          </CardTitle>
          <CardDescription>
            {search.trim() !== "" && "Matching services · "}
            {servicesLine(counts)}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <Input
              aria-label="Search services and accounts"
              autoComplete="off"
              className="min-w-0 flex-1 basis-56"
              onChange={(event) => {
                setSearch(event.currentTarget.value);
              }}
              placeholder="Search services and accounts"
              type="search"
              value={search}
            />
            <div className="flex items-center gap-2">
              <span aria-hidden className="text-muted-foreground text-sm">
                Sort by
              </span>
              <OptionSelect
                aria-label="Sort services by"
                onValueChange={(next) => {
                  setSort(next);
                  keepSort(next);
                }}
                options={SORTS}
                value={sort}
              />
            </div>
          </div>
          <Tabs
            className="min-w-0 flex-col"
            onValueChange={(value) => {
              const found = TABS.find((each) => each.value === value);
              if (found !== undefined) {
                openTab(found.value);
              }
            }}
            value={tab}
          >
            <TabsList className="max-w-full flex-wrap justify-start group-data-horizontal/tabs:h-auto">
              {TABS.map((each) => {
                const count = counts[each.value];
                return (
                  <TabsTrigger key={each.value} value={each.value}>
                    {each.label}
                    {each.value !== "all" && count > 0 && (
                      <Tag
                        tone={
                          each.value === "attention" ? "warning" : "neutral"
                        }
                      >
                        {count}
                      </Tag>
                    )}
                  </TabsTrigger>
                );
              })}
            </TabsList>
            {renderMcpProblems?.(under[tab])}
            {moved?.connecting?.not_yet !== undefined && (
              <p className="text-destructive text-sm" role="alert">
                {moved.name} · {moved.connecting.not_yet}
              </p>
            )}
            {TABS.map((each) => {
              const listed = sorted(under[each.value], places);
              return (
                <TabsContent
                  className="mt-2"
                  key={each.value}
                  value={each.value}
                >
                  {listed.length === 0 ? (
                    <p className="text-muted-foreground border-t py-8 text-center text-sm">
                      {search.trim() === ""
                        ? EMPTY_TAB[each.value]
                        : "No matches in this tab."}
                    </p>
                  ) : (
                    <ul className="flex flex-col divide-y border-t">
                      {listed.map((row) => (
                        <li
                          key={row.name}
                          ref={
                            row === (wantedRow ?? target) &&
                            each.value === "all"
                              ? destination
                              : undefined
                          }
                          tabIndex={-1}
                        >
                          <HoldsRow name={row.name} onHold={hold}>
                            {row.suites.map(renderRow)}
                            {row.steps.map((step, index): ReactNode =>
                              renderStep(step, row.suites.length + index > 0)
                            )}
                            {row.mcp.map((entry): ReactNode =>
                              renderMcp(entry, () => startMcp(entry.id))
                            )}
                            {row.apps.map((app) => (
                              <AppRow app={app} key={app.worker} />
                            ))}
                          </HoldsRow>
                          {each.value === "all" &&
                            row.unserved.map((stored) => (
                              <UnservedRow key={stored.id} row={stored} />
                            ))}
                        </li>
                      ))}
                    </ul>
                  )}
                </TabsContent>
              );
            })}
          </Tabs>
        </CardContent>
      </Card>
      {below}
    </>
  );
};
