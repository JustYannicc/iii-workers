import { Tag } from "console-blocks/blocks/tag";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "console-blocks/ui/card";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "console-blocks/ui/tabs";
import { useState } from "react";
import type { ReactNode } from "react";

import type { Start } from "./actions.ts";
import { AppConnection } from "./app-connection.tsx";
import { KeeperView } from "./keeper-view.tsx";
import type { Tab } from "./look.ts";
import { RefusedRegistration, refusedUnder } from "./refused-registration.tsx";
import { withRefusals } from "./service-list.ts";
import type { ServiceRow } from "./service-list.ts";
import type { StepRow } from "./steps.ts";
import type { Snapshot, SuiteRow } from "./suites.ts";
import { countsOf, servicesLine, tabsOf } from "./tally.ts";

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
  available: "Everything is connected.",
  connected: "Nothing connected yet.",
};

export const Services = ({
  rows,
  refused = [],
  render,
  onStart,
  renderStep,
}: {
  rows: readonly ServiceRow[];
  refused?: Snapshot["refused_registrations"];
  render: (suite: SuiteRow, start: Start, secondary: boolean) => ReactNode;
  onStart: Start;
  renderStep: (row: StepRow, secondary: boolean) => ReactNode;
}) => {
  const [tab, setTab] = useState<Tab>("all");
  // A new waiting account can change tabs. Keep Continue and Reopen where the person clicked.
  const [keep, setKeep] = useState<ReadonlySet<string>>(new Set());
  const renderRow = (row: SuiteRow, index: number): ReactNode =>
    render(
      row,
      (suite, action, way) => {
        if (suite.takes === "web" && tab !== "all") {
          setKeep((before) => new Set(before).add(row.id));
        }
        onStart(suite, action, way);
      },
      index > 0
    );
  const under = tabsOf(rows, tab, keep);
  const counts = countsOf(under, refused.length);
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>Services</h2>
        </CardTitle>
        <CardDescription>{servicesLine(counts)}</CardDescription>
      </CardHeader>
      <CardContent>
        <Tabs
          onValueChange={(value) => {
            const found = TABS.find((each) => each.value === value);
            if (found !== undefined) {
              setKeep(new Set());
              setTab(found.value);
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
                      tone={each.value === "attention" ? "warning" : "neutral"}
                    >
                      {count}
                    </Tag>
                  )}
                </TabsTrigger>
              );
            })}
          </TabsList>
          {TABS.map((each) => {
            const listed = withRefusals(
              under[each.value],
              refusedUnder(refused, each.value)
            );
            return (
              <TabsContent className="mt-2" key={each.value} value={each.value}>
                {listed.length === 0 ? (
                  <p className="text-muted-foreground border-t py-8 text-center text-sm">
                    {EMPTY_TAB[each.value]}
                  </p>
                ) : (
                  <ul className="flex flex-col divide-y border-t">
                    {listed.map((row) =>
                      "refusal" in row ? (
                        <RefusedRegistration
                          key={`refused/${row.refusal.worker}/${row.refusal.service ?? ""}`}
                          row={row.refusal}
                        />
                      ) : (
                      <li key={row.name}>
                        {row.suites.map(renderRow)}
                        {row.steps.map((step, index): ReactNode =>
                          renderStep(step, row.suites.length + index > 0)
                        )}
                        {row.apps.map((app) => (
                          <AppConnection app={app} key={app.worker} />
                        ))}
                        {row.keeper !== undefined && <KeeperView />}
                      </li>
                    )
                    )}
                  </ul>
                )}
              </TabsContent>
            );
          })}
        </Tabs>
      </CardContent>
    </Card>
  );
};
