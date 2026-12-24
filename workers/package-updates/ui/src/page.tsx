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
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import {
  LastUpdate,
  PageScroll,
  useAtomRefresh,
  useAtomValue,
} from "iii-effect-ui/react";
import { PackageCheck } from "lucide-react";

import type { UpdateReport } from "../../src/contracts.ts";
import { report } from "./state.ts";

const Releases = ({ data }: { readonly data: UpdateReport }) => (
  <section className="updates-report">
    <p>
      Last checked <time dateTime={data.checkedAt}>{data.checkedAt}</time>
    </p>
    {data.message ? (
      <StatusPanel detail={data.message} headline="Update policy" />
    ) : null}
    {data.packages.length > 0 ? (
      <List>
        {data.packages.map(({ name, current, latest, reason }) => (
          <ListItem
            as="div"
            key={JSON.stringify([name, latest])}
            label={
              latest === null
                ? `${name} · ${current}`
                : `${name} · ${current} → ${latest}`
            }
            description={reason}
          />
        ))}
      </List>
    ) : null}
    {data.packages.length === 0 && !data.message ? (
      <EmptyState
        title="Up to date"
        description="The last check found no pending releases."
      />
    ) : null}
  </section>
);

export const Summary = () => {
  const result = useAtomValue(report);
  const refresh = useAtomRefresh(report);
  const last = AsyncResult.value(result);
  if (Option.isSome(last)) {
    return (
      <>
        <LastUpdate onRetry={refresh} result={result} />
        {last.value === null ? (
          <EmptyState
            title="No update report"
            description="Waiting for a valid report from the updater."
          />
        ) : (
          <Releases data={last.value} />
        )}
      </>
    );
  }
  return AsyncResult.isFailure(result) ? (
    <StatusPanel
      headline="Could not read the update report"
      detail="Check that the updater and state worker are running."
      variant="alert"
    />
  ) : (
    <Skeleton />
  );
};

export const Page = ({ onRequestClose }: PageRenderProps) => {
  const refresh = useAtomRefresh(report);
  return (
    <PageShell>
      <PageHeader
        title="Updates"
        icon={<PackageCheck size={16} />}
        onClose={onRequestClose}
        actions={<Button onClick={refresh}>Refresh report</Button>}
      />
      <PageMain>
        <PageScroll label="Updates">
          <Summary />
        </PageScroll>
      </PageMain>
    </PageShell>
  );
};
