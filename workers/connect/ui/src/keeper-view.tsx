// The page's first row: where the person's keys are kept and whether that works, as keeper.ts
// words it, with Check now, which asks again past what was kept for a few minutes. Nothing here
// changes where keys are kept: that is set up on the server.
import {
  BlockStateProvider,
  BlockStateRows,
} from "console-blocks/blocks/block-state";
import { Tag } from "console-blocks/blocks/tag";
import { Button } from "console-blocks/ui/button";
import { Card, CardContent } from "console-blocks/ui/card";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useAtomSet, useAtomValue } from "iii-effect-ui/react";
import { KeyRound } from "lucide-react";
import { ServiceLogo } from "service-logos/react";

import {
  CHECK_FAILED,
  CHECK_NOW,
  checkKeeper,
  KEEPER_TITLE,
  keeperChecking,
  keeperRow,
  keeperShown,
  NOT_READ,
} from "./keeper.ts";
import type { KeeperRow } from "./keeper.ts";
import { QUIET } from "./look.ts";

const Logo = ({ row }: { row: KeeperRow | null }) => (
  <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border">
    {row?.logo === "onepassword" ? (
      <ServiceLogo decorative service="onepassword" size={24} />
    ) : (
      <KeyRound aria-hidden className="text-muted-foreground size-5" />
    )}
  </span>
);

const Lines = ({ row }: { row: KeeperRow }) => (
  <>
    <span className="flex flex-wrap items-center gap-2">
      <h2 className="text-sm font-medium">{row.title}</h2>
      <Tag tone={row.tag.tone}>{row.tag.text}</Tag>
    </span>
    <p className="text-sm text-pretty">{row.line}</p>
    {row.older !== null && <p className={QUIET}>{row.older}</p>}
    {row.access !== null && (
      <p className={QUIET}>
        {row.access.text}{" "}
        <a
          className="underline underline-offset-2"
          href={row.access.href}
          rel="noopener noreferrer"
          target="_blank"
        >
          About 1Password service accounts
        </a>
      </p>
    )}
  </>
);

export const KeeperView = () => {
  const shown = useAtomValue(keeperShown);
  const checking = useAtomValue(keeperChecking);
  const lastCheck = useAtomValue(checkKeeper);
  const check = useAtomSet(checkKeeper);
  const row = AsyncResult.isSuccess(shown) ? keeperRow(shown.value) : null;
  const loading = row === null && !AsyncResult.isFailure(shown);
  return (
    <Card aria-busy={loading || checking}>
      <CardContent className="flex flex-wrap items-start gap-3">
        <Logo row={row} />
        <div className="flex min-w-0 flex-1 basis-56 flex-col gap-1">
          {row !== null && <Lines row={row} />}
          {loading && (
            <BlockStateProvider state="loading">
              <BlockStateRows rows={2} />
            </BlockStateProvider>
          )}
          {row === null && !loading && (
            <>
              <h2 className="text-sm font-medium">{KEEPER_TITLE}</h2>
              <p className="text-sm" role="alert">
                {NOT_READ}
              </p>
            </>
          )}
          {row !== null && AsyncResult.isFailure(lastCheck) && (
            <p className="text-destructive text-sm" role="alert">
              {CHECK_FAILED}
            </p>
          )}
        </div>
        <Button
          disabled={checking}
          onClick={() => {
            check(CHECK_NOW);
          }}
          size="sm"
          variant="outline"
        >
          {checking ? "Checking…" : "Check now"}
        </Button>
      </CardContent>
    </Card>
  );
};
