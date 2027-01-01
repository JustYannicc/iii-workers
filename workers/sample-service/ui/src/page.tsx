// The page: the default Sample Service account and its items. When connect has no account, or the
// account must sign in again, the account's row says so with connect's sign-in link. The console
// draws the frame (PageShell, its header with split and close); everything inside is Dashboard
// Blocks from console-blocks, drawn inside `Blocks`, the only place the kit's rules reach, and the
// data is the atom in state.ts.
import { PageHeader, PageMain, PageShell } from "@iii-dev/console-ui";
import type { PageRenderProps } from "@iii-dev/console-ui";
import {
  BlockStateProvider,
  BlockStateRows,
  getBlockState,
} from "console-blocks/blocks/block-state";
import { ConnectionRow } from "console-blocks/blocks/settings";
import type { ConnectionStatus } from "console-blocks/blocks/settings";
import { Blocks } from "console-blocks/react";
import { blockState } from "console-blocks/state";
import { Badge } from "console-blocks/ui/badge";
import { Button, buttonVariants } from "console-blocks/ui/button";
import {
  Card,
  CardAction,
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
import { ExternalLink, RefreshCw } from "lucide-react";
import { ServiceLogo } from "service-logos/react";

import { AccountNotFound } from "../../src/contracts.ts";
import type { Item } from "../../src/contracts.ts";
import { signInOf } from "./sign-in.ts";
import { items } from "./state.ts";

/** The service's id, as connect and service-logos know it. */
const SERVICE = "sample-service";

type Result = ReturnType<typeof useItems>;
const useItems = () => useAtomValue(items);

interface Account {
  readonly status: ConnectionStatus;
  /** In place of the status's own word. */
  readonly label?: string | undefined;
  readonly description: string;
  /** connect's sign-in link, when one opens from this console. */
  readonly signIn?: string | undefined;
}

/** What the account's row says for `result`, with connect's sign-in link when one opens. */
const accountOf = (result: Result): Account | undefined => {
  if (AsyncResult.isSuccess(result)) {
    return {
      description: "The default account. Its items are below.",
      status: "connected",
    };
  }
  if (!AsyncResult.isFailure(result)) {
    return undefined;
  }
  const error = failureOf(result);
  const signIn = signInOf(error, window.location.hostname);
  if (signIn === null) {
    return {
      description: error?.message ?? "Something failed.",
      status: "error",
    };
  }
  const missing = error instanceof AccountNotFound;
  const why = "why" in signIn ? ` ${signIn.why}` : "";
  return {
    description: missing
      ? `No Sample Service account is connected yet.${why}`
      : `The account must sign in again.${why}`,
    label: missing ? undefined : "Signed out",
    signIn: "href" in signIn ? signIn.href : undefined,
    status: missing ? "disconnected" : "revoked",
  };
};

const AccountCard = ({
  account,
}: {
  readonly account: Account | undefined;
}) => (
  <Card>
    <CardHeader>
      <CardTitle>Account</CardTitle>
      <CardDescription>
        The account connect signs this worker in with.
      </CardDescription>
    </CardHeader>
    <CardContent>
      <BlockStateProvider state={account === undefined ? "loading" : undefined}>
        <BlockStateRows rows={1} />
      </BlockStateProvider>
      {account === undefined ? null : (
        <ConnectionRow
          actions={
            account.signIn === undefined ? undefined : (
              <a
                className={buttonVariants({ variant: "outline" })}
                href={account.signIn}
                rel="noreferrer"
                target="_blank"
              >
                <ExternalLink aria-hidden data-icon="inline-start" />
                {account.status === "revoked"
                  ? "Sign in again"
                  : "Connect an account"}
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            )
          }
          description={account.description}
          logo={<ServiceLogo decorative service={SERVICE} size={32} />}
          name="Sample Service"
          status={account.status}
          statusLabel={account.label}
        />
      )}
    </CardContent>
  </Card>
);

const ItemRows = ({ list }: { readonly list: readonly Item[] }) => (
  <ul className="flex flex-col divide-y">
    {list.map((item) => (
      <li
        className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5 text-sm"
        key={item.id}
      >
        <span className="min-w-0 font-medium">{item.name}</span>
        <span className="text-muted-foreground min-w-0 truncate font-mono text-xs">
          {item.id}
        </span>
      </li>
    ))}
  </ul>
);

const ItemsCard = ({
  account,
  result,
}: {
  readonly account: Account | undefined;
  readonly result: Result;
}) => {
  // The last items stay while they are read again, and when that got no answer; LastUpdate dates them.
  const page = Option.getOrUndefined(AsyncResult.value(result));
  const last = page?.items;
  const list = last ?? [];
  const more = page !== undefined && page.next_cursor !== null;
  const empty = more
    ? "No items on this page."
    : "The account has no items yet.";
  // With no account there is nothing to read yet; any other failure is the account's, and its
  // row above says what and offers the way out.
  const unconnected = account?.status === "disconnected";
  const { errorMessage, status } = blockState(
    result,
    () => "The account above says why."
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>Items</CardTitle>
        <CardDescription>
          {more
            ? "Only the first page is shown. More items are available."
            : "What the account holds at Sample Service."}
        </CardDescription>
        {last ? (
          <CardAction>
            <Badge variant="secondary">{list.length}</Badge>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent>
        <BlockStateProvider
          state={unconnected ? "empty" : getBlockState(status, last ?? null)}
          errorMessage={errorMessage}
        >
          <BlockStateRows
            emptyMessage={
              unconnected ? "Connect an account to see its items." : empty
            }
            rows={3}
          />
        </BlockStateProvider>
        {list.length > 0 ? <ItemRows list={list} /> : null}
      </CardContent>
    </Card>
  );
};

export const Page = ({ onRequestClose }: PageRenderProps) => {
  const result = useItems();
  const refresh = useAtomRefresh(items);
  const account = accountOf(result);
  return (
    <PageShell>
      <PageHeader
        actions={
          <Blocks>
            <Button
              disabled={result.waiting}
              onClick={refresh}
              variant="outline"
            >
              <RefreshCw aria-hidden data-icon="inline-start" />
              Refresh
            </Button>
          </Blocks>
        }
        icon={<ServiceLogo decorative service={SERVICE} size={16} />}
        onClose={onRequestClose}
        title="Sample Service"
      />
      <PageMain>
        <PageScroll label="Sample Service">
          <LastUpdate onRetry={refresh} result={result} />
          <Blocks>
            <div className="@container mx-auto flex w-full max-w-3xl flex-col gap-4 p-4">
              <AccountCard account={account} />
              <ItemsCard account={account} result={result} />
            </div>
          </Blocks>
        </PageScroll>
      </PageMain>
    </PageShell>
  );
};
