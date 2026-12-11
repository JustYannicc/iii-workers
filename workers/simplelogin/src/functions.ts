// Every function the worker serves, in one layer the worker and the tests share.
import { serve } from "iii-effect";

import * as account from "./account.ts";
import * as aliases from "./aliases.ts";
import * as contacts from "./contacts.ts";
import * as refused from "./refused.ts";

export const functions = serve(
  ...Object.values(aliases),
  ...Object.values(contacts),
  ...Object.values(account),
  ...Object.values(refused)
);
