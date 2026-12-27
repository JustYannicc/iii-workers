// The issues somebody has open: read again when they are due, and told when they changed.
import { openItems } from "item-pages";

import { ChangeArgs, itemsChanged } from "../contracts/items-change.ts";
import { wroteOn } from "./desk.ts";

export const { clock: openClock, showing } = openItems(
  itemsChanged,
  ChangeArgs,
  wroteOn
);
