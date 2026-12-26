import "iii-effect/private";
import { describe, test } from "vitest";

import { accountsAcross } from "./previous-release/accounts.ts";
import { declarationsAcross } from "./previous-release/declarations.ts";
import { directoryAcross } from "./previous-release/directory.ts";
import { documents, readAlike } from "./previous-release/documents.ts";
import { emptiedAcross } from "./previous-release/emptied.ts";
import { everyColumnRead } from "./previous-release/pool.ts";
import { current, previous } from "./previous-release/release.ts";
import { renewalAcross, stopsOf } from "./previous-release/renewals.ts";
import { sameSchema } from "./previous-release/schema.ts";
import {
  figuresAcross,
  toolWeeksAcross,
  usageAcross,
} from "./previous-release/usage.ts";
import { forecastAcross, warningsAcross } from "./previous-release/watch.ts";

describe.each([
  ["the previous release takes over from this one", current, previous],
  ["this release takes over from the previous one", previous, current],
] as const)("%s", (_, writes, reads) => {
  test("held and signed-out accounts stay out, and the rest renew", async () => {
    await accountsAcross(writes, reads);
  });

  test.each(stopsOf(writes))("a renewal that stopped $at", async (stop) => {
    await renewalAcross(stop, writes, reads);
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

// Last: it looks at what all tests above stored.
test("the previous release saw a value in every stored column", () => {
  everyColumnRead();
});
