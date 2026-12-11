// The page: the default Sample Service account's items. When connect has no account, or the
// account must sign in again, it says so with connect's sign-in link. Components are iii's own;
// the data is the atom in state.ts.
import {
  Button,
  EmptyState,
  List,
  ListItem,
  PageHeader,
  PageMain,
  PageShell,
  Skeleton,
  StatusPanel,
} from "@iii-dev/console-ui";
import type { PageRenderProps } from "@iii-dev/console-ui";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { failureOf } from "iii-effect-ui";
import { useAtomRefresh, useAtomValue } from "iii-effect-ui/react";
import { Boxes, ExternalLink } from "lucide-react";

import type { Item } from "../../src/contracts.ts";
import { signInOf } from "./sign-in.ts";
import { items } from "./state.ts";

type Result = ReturnType<typeof useItems>;
const useItems = () => useAtomValue(items);

/** What a failure asks of the person, with connect's sign-in link when the account needs one. */
const Failure = ({ result }: { readonly result: Result }) => {
  const error = failureOf(result);
  const signIn = signInOf(error, window.location.hostname);
  const why = signIn !== null && "why" in signIn ? signIn.why : undefined;
  return (
    <StatusPanel
      action={
        signIn === null || !("href" in signIn) ? undefined : (
          <Button asChild size="sm" variant="secondary">
            <a href={signIn.href} rel="noreferrer" target="_blank">
              <ExternalLink aria-hidden="true" size={16} />
              Connect an account
            </a>
          </Button>
        )
      }
      detail={why ?? error?.message ?? "Something failed."}
      headline="The items could not be read"
      variant="alert"
    />
  );
};

const Items = ({ list }: { readonly list: readonly Item[] }) =>
  list.length === 0 ? (
    <EmptyState description="The account has no items yet." title="No items" />
  ) : (
    <List className="sample-service-items">
      {list.map((item) => (
        <ListItem
          as="div"
          description={item.id}
          key={item.id}
          label={item.name}
        />
      ))}
    </List>
  );

const Body = ({ result }: { readonly result: Result }) => {
  if (AsyncResult.isSuccess(result)) {
    return <Items list={result.value.items} />;
  }
  return AsyncResult.isFailure(result) ? (
    <Failure result={result} />
  ) : (
    <Skeleton />
  );
};

export const Page = ({ onRequestClose }: PageRenderProps) => {
  const result = useItems();
  const refresh = useAtomRefresh(items);
  return (
    <PageShell>
      <PageHeader
        actions={
          <Button disabled={result.waiting} onClick={refresh}>
            Refresh
          </Button>
        }
        icon={<Boxes size={16} />}
        onClose={onRequestClose}
        title="Sample Service"
      />
      <PageMain>
        <Body result={result} />
      </PageMain>
    </PageShell>
  );
};
