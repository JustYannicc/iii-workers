// What GitLab reads out of a text: commands it carries out, whom it tells, which issues it closes.
// The cases of commands are GitLab's own, from spec/lib/gitlab/quick_actions/extractor_spec.rb and
// spec/lib/banzai/pipeline/quick_action_pipeline_spec.rb, and what may look like one.
import assert from "node:assert/strict";

import { test } from "vitest";

import { closesIn, mayName, mentionsIn, quickActionIn } from "../src/texts.ts";

const COMMANDS = [
  ["alone", "/merge"],
  ["after words", "Looks good\n/merge"],
  ["in capitals", "/MERGE"],
  ["with what it takes", "/assign @ada"],
  ["with blanks after it", "/close  "],
  ["with a tab after it", "/close\tx"],
  ["behind a carriage return, which GitLab drops first", "Hi\r\n/close\r\n"],
  ["split by a carriage return", "/clo\rse"],
  ["after an HTML comment", "<!-- x -->\n/close"],
  ["after a block of code", "```\nsome code\n```\n/close"],
  ["between two blocks of code", "```\na\n```\n/close\n```\nb\n```"],
  [
    "in a block of code that never ends the way it began",
    "```\na\n``` x\n/close",
  ],
  ["after a fence that is indented away", "    ```\n/close\n    ```"],
  ["after a block closed by a longer fence", "```\na\n````\n/close\n```"],
  ["one GitLab may add tomorrow", "/ship_it now"],
  // GitLab passes these over; which lines a quote or HTML holds is not judged here.
  ["in a quote's next line", "> Text\n/reopen"],
  ["in a quote of several lines", ">>>\n/close\n>>>"],
  ["in HTML", "<p>\n/close\n</p>"],
  ["in inline code over several lines", "`Text\n/close\n`"],
] as const;
for (const [what, text] of COMMANDS) {
  test(`a command ${what} is refused`, () => {
    assert.match(
      quickActionIn(text) ?? "",
      /^a line of the text begins with /u
    );
  });
}

const HARMLESS = [
  ["a path", "/usr/bin/env node"],
  ["a path with an ending", "/etc/hosts.allow is wrong"],
  ["a word with a stop", "/merge. Then deploy"],
  ["a command inside a line", "then type /merge here"],
  ["a blank before it", " /merge"],
  ["a quoted line", "> /merge"],
  ["inline code", "`/merge`"],
  ["a list", "- /merge"],
  ["a block of code", "Try:\n```\n/merge\n/close\n```\nand see"],
  ["a block of code in a language", "```sh\n/merge\n```"],
  ["two slashes", "// merge"],
  ["a slash alone", "/ merge"],
  ["nothing", ""],
] as const;
for (const [what, text] of HARMLESS) {
  test(`${what} is no command`, () => {
    assert.equal(quickActionIn(text), undefined);
  });
}

test("a refused command names the function that does it", () => {
  assert.match(quickActionIn("/Merge") ?? "", /use gitlab::mr::merge$/u);
  assert.match(
    quickActionIn("/run_pipeline") ?? "",
    /use gitlab::pipeline::run$/u
  );
  assert.match(
    quickActionIn("/constructor") ?? "",
    /put a blank before the slash$/u
  );
});

test("everyone a text may tell is found once, however the @ is written", () => {
  assert.deepEqual(
    mentionsIn(
      "@ada, @ada and (@team/ops). &#64;eve &commat;bob ada@example.com @all"
    ),
    ["@ada", "@team/ops", "@all", "@eve", "@bob"]
  );
});

test("a name counts as it is written and as GitLab shows it", () => {
  const names = [
    ["cc @&#103;race", ["@grace"]],
    ["cc @&#x67;race and &#64grace", ["@grace"]],
    ["_cc_@grace", ["@grace"]],
    ["@grace&#46;hopper", ["@grace", "@grace.hopper"]],
    ["@grace&period;hopper", ["@grace", "@grace.hopper"]],
    ["@grace\\_h", ["@grace", "@grace_h"]],
    ["[hi](%40grace)", ["@grace"]],
    ['<a href="&#37;40%67race">hi</a>', ["@grace"]],
    ["100%40", []],
    ["[hi](&percnt;40grace)", ["@grace"]],
    ["&percnt;40&percnt;67race", ["@grace"]],
    ["<p>x&nbsp@grace &copy@ada</p>", ["@grace", "@ada"]],
    ["<p>&copy&#64;grace</p>", ["@grace"]],
    ["<p>&copy&#x40;grace</p>", ["@grace"]],
    ["<p>&copy&commat;grace</p>", ["@grace"]],
    ['<a href="&copy%40grace">hi</a>', ["@grace"]],
    ["R&D@example.com", []],
    ["&#9999999999;", []],
  ] as const;
  for (const [text, expected] of names) {
    assert.deepEqual(mentionsIn(text), expected, text);
  }
});

test("what may name somebody is any @, however written, and any character by its number", () => {
  for (const text of [
    "a@b",
    "&commat",
    "&#64;",
    "&#x40",
    "&#103",
    "[x](%40ada)",
    ...[
      "UnderBar",
      "bsol",
      "commat",
      "fjlig",
      "lowbar",
      "num",
      "percnt",
      "period",
      "sol",
    ].flatMap((name) => [`&${name};`, `&${name}40`, `&amp;${name};`]),
    "&amp;amp;commat;",
    "&amp#64;",
    "&AMP;&#x40;",
    "%67",
  ]) {
    assert.ok(mayName(text), text);
  }
  for (const text of [
    undefined,
    "",
    "Closes #4 & more",
    "R&D",
    "50% of it",
    "R&amp;D",
    "a &lt; b &gt; c&nbsp;&quot;d&quot;",
    "so &mdash; &rarr; f(&x);",
  ]) {
    assert.ok(!mayName(text));
  }
});

test("a broken escape is passed over, and hides no name after it", () => {
  for (const broken of ["%4", "%zz", "%", "%e0%a4", "&#x110000;"]) {
    assert.deepEqual(mentionsIn(broken), [], broken);
    assert.deepEqual(
      mentionsIn(`${broken} [hi](%40grace) @ada`),
      ["@ada", "@grace"],
      broken
    );
  }
});

test("the issues a text closes are GitLab's default closing words and references", () => {
  assert.deepEqual(
    closesIn(
      "Fix #20, Fixes #21 and Closes group/otherproject#22.\nThis commit is also related to #17 and fixes #18, #19\nand https://gitlab.example.com/group/otherproject/-/issues/23."
    ),
    [
      "#20",
      "#21",
      "group/otherproject#22",
      "#18",
      "#19",
      "https://gitlab.example.com/group/otherproject/-/issues/23",
    ]
  );
  assert.deepEqual(closesIn("Related to #5, see #6"), []);
  assert.deepEqual(
    closesIn(
      "Closes https://gitlab.com/team/engine/issues/4 and [issue:5], [work_item:team/engine/6], https://gitlab.com/team/engine/-/issues/incident/7. Fixes GL-8, https://example.com/x and #9"
    ),
    [
      "https://gitlab.com/team/engine/issues/4",
      "[issue:5]",
      "[work_item:team/engine/6]",
      "https://gitlab.com/team/engine/-/issues/incident/7",
      "GL-8",
      "#9",
    ]
  );
  assert.deepEqual(closesIn("implements: issues #1 and #2"), ["#1", "#2"]);
  // Only what the closing words are followed by as it is written counts, in the form GitLab shows.
  const FOUR = "https://gitlab.com/team/engine/-/issues/4";
  for (const four of ["&#52;", "%34"]) {
    assert.deepEqual(
      closesIn(`Closes https://gitlab.com/team/engine/-/issues/${four}`),
      [FOUR]
    );
  }
  assert.deepEqual(
    closesIn(String.raw`Closes team/engine\#1, fixes&Tab;#2`),
    []
  );
});
