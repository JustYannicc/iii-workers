import {
  Button,
  ConfirmDialog,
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
import {
  PageScroll,
  useAtom,
  useAtomRefresh,
  useAtomValue,
} from "iii-effect-ui/react";
import { Vault } from "lucide-react";

import { confirming, inventory, removeOne } from "./state.ts";

const RemovalStatus = () => {
  const result = useAtomValue(removeOne);
  if (result.waiting) {
    return <StatusPanel headline="Checking the item and its references…" />;
  }
  if (AsyncResult.isFailure(result)) {
    return (
      <StatusPanel
        headline="Removal could not be confirmed"
        detail="Refresh the list before trying again."
        variant="alert"
      />
    );
  }
  if (!AsyncResult.isSuccess(result)) {
    return null;
  }
  const [id] = result.value.ids;
  return id === undefined ? (
    <StatusPanel
      headline="Nothing removed"
      detail="The item is missing, protected or in use."
      variant="warn"
    />
  ) : (
    <StatusPanel headline={`Removed item ${id}`} variant="success" />
  );
};

const Items = () => {
  const result = useAtomValue(inventory);
  const [selected, select] = useAtom(confirming);
  const [removal, remove] = useAtom(removeOne);
  if (AsyncResult.isFailure(result)) {
    return (
      <StatusPanel
        headline="Inventory unavailable"
        detail="Check the vault connection and the secrets worker."
        variant="alert"
      />
    );
  }
  if (!AsyncResult.isSuccess(result)) {
    return <Skeleton />;
  }
  if ("error" in result.value) {
    return (
      <StatusPanel
        headline="Inventory unavailable"
        detail={result.value.error.message}
        variant="alert"
      />
    );
  }
  const rows = result.value.items.filter((item) => !item.referenced);
  if (rows.length === 0) {
    return (
      <EmptyState
        title="No unreferenced items"
        description="Every tagged item in this vault has a current reference."
      />
    );
  }
  const pending = rows.find((row) => row.id === selected);
  return (
    <>
      <List className="onepassword-items">
        {rows.map((item) => (
          <ListItem
            as="div"
            description={`${item.id} · Created ${new Date(item.createdAt).toLocaleString()}`}
            key={item.id}
            label={item.title}
            trailing={
              item.removableAt === undefined ? (
                <Button
                  aria-label={`Remove ${item.title} (${item.id})`}
                  disabled={removal.waiting || result.waiting}
                  onClick={() => {
                    select(item.id);
                  }}
                  size="sm"
                  variant="secondary"
                >
                  Remove
                </Button>
              ) : (
                <span>
                  Protected until {new Date(item.removableAt).toLocaleString()}
                </span>
              )
            }
          />
        ))}
      </List>
      {pending !== undefined && pending.removableAt === undefined && (
        <ConfirmDialog
          confirmLabel="Remove"
          description={`This deletes item ${pending.id} from 1Password if it still has no reference. You cannot undo this here.`}
          onConfirm={() => {
            select(null);
            remove(pending.id);
          }}
          onOpenChange={(open) => {
            if (!open) {
              select(null);
            }
          }}
          open
          title={`Remove ${pending.title}?`}
          tone="danger"
        />
      )}
    </>
  );
};

export const Page = ({ onRequestClose }: PageRenderProps) => {
  const result = useAtomValue(inventory);
  const refresh = useAtomRefresh(inventory);
  return (
    <PageShell>
      <PageHeader
        actions={
          <Button disabled={result.waiting} onClick={refresh}>
            Refresh
          </Button>
        }
        description="Unreferenced items in the configured vault"
        icon={<Vault size={16} />}
        onClose={onRequestClose}
        title="1Password"
      />
      <PageMain>
        <PageScroll label="1Password">
          <RemovalStatus />
          <Items />
        </PageScroll>
      </PageMain>
    </PageShell>
  );
};
