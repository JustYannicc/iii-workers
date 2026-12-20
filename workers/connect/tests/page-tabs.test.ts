// The Services card's tabs at phone width: they wrap onto a second line rather than scrolling
// sideways under a scrollbar, and the kit's fixed height gives way so a wrapped line shows.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { test } from "vitest";

const PAGE = readFileSync(
  new URL("../ui/src/services.tsx", import.meta.url),
  "utf-8"
);
const TABS_LIST = /<TabsList className="(?<classes>[^"]*)"/u;

test("the Services tabs wrap, with no sideways scroll, and their height follows their lines", () => {
  const classes = TABS_LIST.exec(PAGE)?.groups?.classes?.split(" ") ?? [];
  assert.ok(classes.includes("flex-wrap"), classes.join(" "));
  assert.ok(
    classes.includes("group-data-horizontal/tabs:h-auto"),
    classes.join(" ")
  );
  assert.equal(
    classes.some((each) => each.startsWith("overflow-x")),
    false
  );
});
