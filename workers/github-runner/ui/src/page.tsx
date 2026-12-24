// The page: which repositories' jobs run here, what each is doing and how its last job ended, and
// the one line a workflow needs. The console draws the frame; inside it, Dashboard Blocks.
import { PageHeader, PageMain, PageShell } from "@iii-dev/console-ui";
import type { PageRenderProps } from "@iii-dev/console-ui";
import {
  BlockStateProvider,
  BlockStateRows,
  getBlockState,
} from "console-blocks/blocks/block-state";
import { Blocks } from "console-blocks/react";
import { blockState } from "console-blocks/state";
import { Badge } from "console-blocks/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "console-blocks/ui/card";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { failureOf } from "iii-effect-ui";
import {
  LastUpdate,
  PageScroll,
  useAtomRefresh,
  useAtomValue,
} from "iii-effect-ui/react";
import { Workflow } from "lucide-react";

import type { RepositoryStatus } from "../../src/contracts.ts";
import { board } from "./state.ts";

type Row = typeof RepositoryStatus.Type;

const STATES = {
  failing: { tone: "destructive", word: "Not working" },
  held: { tone: "destructive", word: "Job can't start" },
  paused: { tone: "outline", word: "Paused" },
  running: { tone: "default", word: "Running a job" },
  starting: { tone: "outline", word: "Starting" },
  waiting: { tone: "secondary", word: "Ready" },
} as const;

/** GitHub's words for a job's end, as a person says them. */
const wordFor = (result: string) =>
  result === "canceled" ? "was cancelled" : result;

const lastOf = ({ last_job: last }: Row) =>
  last === null
    ? "No job has run here yet."
    : `Last job: ${last.job} ${wordFor(last.result)}, ${new Date(last.finished_at).toLocaleString()}`;

/** What the empty list says: what is missing, or that nobody has named a repository. */
const emptyFor = (problem: string | null) =>
  problem === null
    ? "No repository runs its jobs here yet."
    : `Nothing can run here yet: ${problem}. Whoever runs this server sets it.`;

const Repository = ({ row }: { readonly row: Row }) => (
  <li className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3">
    <div className="flex min-w-0 flex-col gap-1">
      <a
        className="min-w-0 truncate text-sm font-medium underline-offset-4 hover:underline"
        href={`https://github.com/${row.repository}/actions`}
        rel="noopener noreferrer"
        target="_blank"
      >
        {row.repository}
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
      <span className="text-muted-foreground text-sm text-pretty">
        {row.why ?? lastOf(row)}
      </span>
    </div>
    <Badge variant={STATES[row.state].tone}>{STATES[row.state].word}</Badge>
  </li>
);

export const Page = ({ onRequestClose }: PageRenderProps) => {
  const result = useAtomValue(board);
  const refresh = useAtomRefresh(board);
  const { errorMessage, status } = blockState(
    result,
    (failure) => failureOf(failure)?.message ?? "Something failed."
  );
  const shown = Option.getOrUndefined(AsyncResult.value(result));
  return (
    <PageShell>
      <PageHeader
        description="GitHub Actions jobs of your private repositories, on your own machine"
        icon={<Workflow size={16} />}
        onClose={onRequestClose}
        title="GitHub jobs"
      />
      <PageMain>
        <PageScroll label="GitHub jobs">
          <LastUpdate onRetry={refresh} result={result} />
          <Blocks>
            <div className="@container mx-auto flex w-full max-w-3xl flex-col gap-4 p-4">
              <Card>
                <CardHeader>
                  <CardTitle>Repositories</CardTitle>
                  <CardDescription>
                    Each job gets a virtual machine of its own, which is deleted
                    afterwards. One job runs at a time.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <BlockStateProvider
                    errorMessage={errorMessage}
                    state={getBlockState(status, shown?.repositories ?? null)}
                  >
                    <BlockStateRows
                      emptyMessage={emptyFor(shown?.problem ?? null)}
                      rows={2}
                    />
                  </BlockStateProvider>
                  <ul aria-live="polite" className="flex flex-col divide-y">
                    {shown?.repositories.map((row) => (
                      <Repository key={row.repository} row={row} />
                    ))}
                  </ul>
                </CardContent>
              </Card>
              {shown === undefined ? null : (
                <Card>
                  <CardHeader>
                    <CardTitle>In a workflow</CardTitle>
                    <CardDescription>
                      A job runs here when its workflow says so.
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    <code className="font-mono text-sm">{`runs-on: ${shown.label}`}</code>
                  </CardContent>
                </Card>
              )}
            </div>
          </Blocks>
        </PageScroll>
      </PageMain>
    </PageShell>
  );
};
