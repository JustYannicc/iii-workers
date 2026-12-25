// Keeping a play in the person's watch history: what both ways of following plays do.
import { Effect } from "effect";
import { call, failureName } from "iii-effect";
import type { Play } from "watching/backend";
import { record } from "watching/contracts";

/** Records a play; whether the history took it, and whether that changed anything. */
export const keep = (
  play: Play,
  account: string | undefined,
  source: "live" | "import" = "live"
) =>
  call(record, {
    ...play,
    ...(account === undefined ? {} : { account }),
    source,
  }).pipe(
    Effect.map(({ change }) => ({
      changed: change === "unchanged" ? 0 : 1,
      ok: true,
    })),
    Effect.catchTag(["CallFailed", "HistoryUnavailable"], (failure) =>
      Effect.as(
        Effect.logWarning(
          `a Plex play was not recorded: ${failureName(failure)}`
        ),
        {
          changed: 0,
          ok: false,
        }
      )
    )
  );
