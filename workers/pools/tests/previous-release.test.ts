import "iii-effect/private";
import { describe, test } from "vitest";

import { accountsAcross } from "./previous-release/accounts.ts";
import { answersAcross } from "./previous-release/claude-answers.ts";
import {
  stopsKnown,
  otherStopsRefused,
} from "./previous-release/clean-stop.ts";
import { declarationsAcross } from "./previous-release/declarations.ts";
import { directoryAcross } from "./previous-release/directory.ts";
import { documents, readAlike } from "./previous-release/documents.ts";
import { emptiedAcross } from "./previous-release/emptied.ts";
import {
  runningAcross,
  seatRunningBetween,
} from "./previous-release/family-week.ts";
import { everyColumnRead } from "./previous-release/pool.ts";
import { current, previous } from "./previous-release/release.ts";
import { renewalAcross, stops } from "./previous-release/renewals.ts";
import { sameSchema } from "./previous-release/schema.ts";
import { overlapAcross } from "./previous-release/settlements.ts";
import {
  figuresAcross,
  refusalsAcross,
  toolWeeksAcross,
  usageAcross,
} from "./previous-release/usage.ts";
import {
  forecastAcross,
  paidUsageAcross,
  paidUsageEndsBetween,
  seatAcross,
  waitAcross,
  warningsAcross,
} from "./previous-release/watch.ts";

describe.each([
  ["the previous release takes over from this one", current, previous],
  ["this release takes over from the previous one", previous, current],
] as const)("%s", (_, writes, reads) => {
  test("held and signed-out accounts stay out, and the rest renew", async () => {
    await accountsAcross(writes, reads);
  });

  test.each(stops)("a renewal that stopped $at", async (stop) => {
    await renewalAcross(stop, writes, reads);
  });

  test("overlapping answers count until a reading covers them, and never too little", async () => {
    await overlapAcross(writes, reads);
  });

  test("a request cut off by the takeover is charged as booked, and its account serves", async () => {
    await runningAcross(writes, reads);
  });

  test("every request is counted once", async () => {
    await usageAcross(writes, reads);
  });

  test("a sealed quarter and its prices mean the same", async () => {
    await figuresAcross(writes, reads);
  });

  test("a closed week of tool counts is delivered once", async () => {
    await toolWeeksAcross(writes, reads);
  });

  test("withdrawn keys stay withdrawn and enrollment stays verified", async () => {
    await directoryAcross(writes, reads, false);
  });

  test("so does enrollment an administrator started anew", async () => {
    await directoryAcross(writes, reads, true);
  });

  test("held accounts stay held in the readings and no warning is sent twice", async () => {
    await warningsAcross(writes, reads);
  });

  test.each(
    [false, true].flatMap((claude) =>
      [false, true].flatMap((alone) =>
        [true, false].map((sent) => ({
          claude,
          alone,
          sent,
          provider: claude ? "Claude" : "ChatGPT",
          message: sent ? "sent" : "still queued",
          which: alone ? "that is the only one" : "beside another one",
        }))
      )
    )
  )(
    "with its message $message, a $provider account left out because of paid use $which is told once",
    async (paid) => {
      await paidUsageAcross(writes, reads, paid);
    }
  );

  test("figures from a Claude account's answers read the same", async () => {
    await answersAcross(writes, reads);
  });

  test("the reading of a Claude seat without a weekly limit is kept", async () => {
    await seatAcross(writes, reads);
  });

  test("the forecast keeps the weeks the other release measured", async () => {
    await forecastAcross(writes, reads);
  });

  test("the record of a signed-out account is known", async () => {
    await emptiedAcross(writes, reads);
  });

  test("a declaration of every kind of account means the same", () => {
    declarationsAcross(writes, reads);
  });

  test.each(documents)("every $name reads the same", async (document) => {
    await readAlike(document, writes, reads);
  });
});

test("this release changes nothing of the database the previous one does not know", async () => {
  await sameSchema();
});

test("a start that waited for its first reading means nothing to the previous release", async () => {
  await waitAcross(previous);
});

test("a database with recorded clean stops passes the restore check", async () => {
  await stopsKnown();
});

test.each([
  [
    "with another column",
    "ALTER TABLE gateway_usage_stops ADD COLUMN reason text",
    "unclassified_schema",
  ],
  [
    "of another login",
    "ALTER TABLE gateway_usage_stops OWNER TO pool_watch",
    "unexpected_table_or_permissions",
  ],
  [
    "from the future",
    "UPDATE gateway_usage_stops SET resumed_at = 1900000000000",
    "after_cutoff",
  ],
])("a record of stops %s is refused", async (_, change, reason) => {
  await otherStopsRefused(change, reason);
});

// Last: it looks at what all tests above stored.
test("the previous release saw a value in every stored column", () => {
  everyColumnRead();
});

test("an account that is used again under the previous release is not told days later", async () => {
  await paidUsageEndsBetween(previous);
});

test("a request left running on a seat without a common week is settled by the previous release", async () => {
  await seatRunningBetween(previous);
});

test("requests refused together arrive once at the previous release", async () => {
  await refusalsAcross(current, previous);
});
