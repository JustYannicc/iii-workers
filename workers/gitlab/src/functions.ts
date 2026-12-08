// Every function the worker serves, in one layer the worker and the tests share.
import { serve } from "iii-effect";

import * as ci from "./ci.ts";
import * as files from "./files.ts";
import * as inbox from "./inbox.ts";
import * as issues from "./issues.ts";
import * as mrs from "./mrs.ts";
import * as planned from "./planned.ts";
import * as repos from "./repos.ts";
import * as reviews from "./reviews.ts";
import * as search from "./search.ts";

export const functions = serve(
  ...Object.values(repos),
  ...Object.values(mrs),
  ...Object.values(reviews),
  ...Object.values(issues),
  ...Object.values(ci),
  ...Object.values(search),
  ...Object.values(files),
  ...Object.values(inbox),
  ...Object.values(planned)
);
