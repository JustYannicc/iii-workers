import assert from "node:assert/strict";

import { test } from "vitest";

import { recorded, sourceOf } from "./commit-message.ts";

const edited = [
  "Drop a line from NOTICE",
  "",
  "# Please enter the commit message for your changes.",
  "# ------------------------ >8 ------------------------",
  "# Do not modify or remove the line above.",
  "diff --git a/NOTICE b/NOTICE",
  "-a line naming what comes later",
].join("\n");

test("through an editor, git's # lines and the diff below the scissors are not the message", () => {
  assert.equal(recorded(edited, ""), "Drop a line from NOTICE\n");
  assert.equal(recorded(edited, "template"), "Drop a line from NOTICE\n");
  assert.equal(recorded(edited, "commit"), "Drop a line from NOTICE\n");
});

test("from -m or -F a # line is part of the message, and is checked", () => {
  assert.equal(
    recorded("Subject\n\n# kept, as git keeps it", "message"),
    "Subject\n\n# kept, as git keeps it"
  );
  assert.equal(
    recorded(
      "Subject\n# ------------------------ >8 ------------------------\ndiff",
      "message"
    ),
    "Subject"
  );
});

test("-m with -e still opens the editor: git's own comment makes it an edited message", () => {
  assert.equal(recorded(edited, "message"), "Drop a line from NOTICE\n");
});

test("with no record, or git set to comment or clean up otherwise, the whole message is checked", () => {
  assert.equal(recorded(edited, undefined), edited);
  assert.equal(
    recorded(edited, "none", { cleanup: "", commentChar: ";" }),
    edited
  );
  assert.equal(
    recorded(edited, "none", { cleanup: "verbatim", commentChar: "" }),
    edited
  );
  assert.equal(
    recorded(edited, "none", { cleanup: "default", commentChar: "#" }),
    "Drop a line from NOTICE\n"
  );
});

test("a missing source, or lefthook's placeholder for it, is recorded as none", () => {
  assert.equal(sourceOf(""), "none");
  assert.equal(sourceOf("{2}"), "none");
  assert.equal(sourceOf("message"), "message");
});
