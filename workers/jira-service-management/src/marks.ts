// What each generated write of Service Management, Assets and Operations does in a person's name,
// one entry each, by area. A write Atlassian adds has none, and the worker, its tests and
// `pnpm check:worker` stop until it does.
import { alerts } from "./marks/alerts.ts";
import { assetsSetup } from "./marks/assets-setup.ts";
import { assets } from "./marks/assets.ts";
import { connections } from "./marks/connections.ts";
import { everyTeam } from "./marks/every-team.ts";
import { everyone } from "./marks/everyone.ts";
import { later } from "./marks/later.ts";
import { onCall } from "./marks/on-call.ts";
import { own } from "./marks/own.ts";
import { reaching } from "./marks/reaching.ts";
import type { DeskMarks } from "./marks/refusing.ts";
import { customers, requests } from "./marks/requests.ts";
import { unshowable } from "./marks/unshowable.ts";

export const marks: DeskMarks = {
  ...alerts,
  ...assets,
  ...assetsSetup,
  ...connections,
  ...customers,
  ...everyTeam,
  ...everyone,
  ...later,
  ...onCall,
  ...own,
  ...reaching,
  ...requests,
  ...unshowable,
};
