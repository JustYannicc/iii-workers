// What each generated write of Confluence does in a person's name, one entry each, by area. A write
// Atlassian adds has none, and the worker, its tests and `pnpm check:worker` stop until it does.
import { access } from "./marks/access.ts";
import { containers } from "./marks/containers.ts";
import { edits } from "./marks/edits.ts";
import { history } from "./marks/history.ts";
import { hung } from "./marks/hung.ts";
import { looks } from "./marks/looks.ts";
import { own } from "./marks/own.ts";
import { pages } from "./marks/pages.ts";
import { redactions } from "./marks/redacting.ts";
import type { ConfluenceMarks } from "./marks/refusing.ts";
import { rows } from "./marks/rows.ts";
import { smartLinks } from "./marks/smart-links.ts";
import { spaces } from "./marks/spaces.ts";
import { talk } from "./marks/talk.ts";
import { tree } from "./marks/tree.ts";
import { unshowable } from "./marks/unshowable.ts";

export const marks: ConfluenceMarks = {
  ...access,
  ...containers,
  ...edits,
  ...history,
  ...hung,
  ...looks,
  ...own,
  ...pages,
  ...redactions,
  ...rows,
  ...smartLinks,
  ...spaces,
  ...talk,
  ...tree,
  ...unshowable,
};
