import assert from "node:assert/strict";

import { test } from "vitest";

import { heldPage } from "../src/decide/page.ts";
import { isCredential, shownOf } from "../src/decide/shown.ts";
import { held } from "./decide-world.ts";

const shownScript = (script: string) =>
  shownOf({ ...held, arguments: { script } });
const textOf = (script: string) => shownScript(script).lines[0]?.text ?? "";
const pageOf = (script: string) => {
  const call = { ...held, arguments: { script } };
  return heldPage(call, shownOf(call), held.pending_at).html;
};

test("each line of a longer text has a number, and its name says how much there is", () => {
  const html = pageOf(
    `# ${"a long remark ".repeat(140).trim()}\nprint(1)\n\ndone()`
  );
  assert.match(
    html,
    /<dt>script <span>\(4 lines, 1,978 characters\)<\/span><\/dt>/u
  );
  assert.match(
    html,
    /<ol class="text"><li># a long[^<]*<\/li><li>print\(1\)<\/li><li><\/li><li>done\(\)<\/li><\/ol>/u
  );
  // A name an agent chose cannot say it.
  const forged = { ...held, arguments: { "script (1 line)": "a\nb" } };
  assert.match(
    heldPage(forged, shownOf(forged), 0).html,
    /<dt>&quot;script \(1 line\)&quot; <span>\(2 lines, 3 characters\)<\/span>/u
  );
  assert.doesNotMatch(pageOf("short"), /<ol|character/u);
  assert.match(pageOf("a\nb\n"), /\(2 lines, 4 characters\)/u);
});

test("what stands far to the right of a line is brought back into sight", () => {
  assert.equal(
    textOf(`print(volume)${" ".repeat(90)}; volume.delete()`),
    "print(volume) [90 spaces] ; volume.delete()"
  );
  assert.equal(
    textOf(`if x:\n${" ".repeat(70)}go()`),
    "if x:\n [70 spaces] go()"
  );
  // What people write: indented lines, and columns a few spaces apart.
  const usual = `if x:\n${" ".repeat(24)}go()  # why\na       b`;
  assert.equal(textOf(usual), usual);
});

test("a letter that passes for another has its number beside it", () => {
  assert.equal(
    textOf('Bucket("ex\u0430mple-backups")'),
    'Bucket("ex\u0430[U+0430]mple-backups")'
  );
  // A word of lookalikes alone, beside our letters.
  assert.equal(
    textOf("open \u0441\u043E\u0440\u0443"),
    "open \u0441[U+0441]\u043E[U+043E]\u0440[U+0440]\u0443[U+0443]"
  );
  assert.equal(textOf("rm \uFF0Dr"), "rm \uFF0D[U+FF0D]r");
  for (const plain of [
    "Привет, мир",
    "print Привет",
    "ABC株式会社のページ",
    "Grüße über Köln, naïve façade",
    "Καλημέρα κόσμε",
  ]) {
    assert.equal(textOf(plain), plain);
  }
});

const said = (script: string) => shownScript(script).notable;

test("what is easily read past is said before the text too", () => {
  assert.deepEqual(said("print(1)\n\tdone()"), []);
  assert.deepEqual(said("ex\u0430mple\u200B"), ["letters", "unseen"]);
  assert.deepEqual(said(`a${" ".repeat(90)}b`), ["gap"]);
  const html = pageOf("a\nex\u0430mple");
  const note = html.indexOf("letters or signs that look like others");
  assert.ok(note > 0 && note < html.indexOf("<ol"));
  // What is hidden says nothing of what it holds.
  assert.deepEqual(said(["password", "ex\u0430mple1234"].join("=")), []);
});

test("a line that only says where a credential comes from is shown, and can be allowed", () => {
  for (const line of [
    'token = os.environ["DEPLOY_TOKEN"]',
    'password = boto3.client("vault").get_value(Id="example/app")["Value"]',
    'secret = subprocess.check_output(["tool", "get-session-token"], text=True)',
    'command = "token=$(tool login --region eu-central-1) && next"',
    'export TOKEN="$DEPLOY_TOKEN"',
    ["API_KEY=$", "{DEPLOY_KEY}"].join(""),
    'headers={"Authorization": token_from_vault}',
    "const token = getToken(client);",
    "const apiKey = process.env.DEPLOY_KEY;",
    'token = os.environ["A"]  # from the vault',
    'if x:\n    token = os.environ["A"]\nif y:\n    go()',
    'headers = {\n  "token": os.environ["A"],\n  "accept": "text"\n}',
    "TOKEN=$(tool login)\n./deploy.sh\n[ -n x ] && go",
    "TOKEN=$(tool login)\n../deploy.sh",
    "if x; then\n  TOKEN=$(tool login)\nelse\n  go\nfi",
    "TOKEN=$(tool login)\nif [ -n x ]; then go; fi; if y; then",
    "if (x) {\n  token = process.env.TOKEN\n}\nif (y) go()",
    "TOKEN=$DEPLOY_TOKEN ./deploy.sh",
  ]) {
    const script = `first()\n${line}\nlast()`;
    const { blocked, lines } = shownScript(script);
    assert.deepEqual(blocked, [], line);
    assert.equal(lines[0]?.text, script);
  }
});

const RANDOM = "Xk29fjQ0aLm3";
test("a credential itself stays hidden and cannot be allowed, and so does what may be one", () => {
  for (const line of [
    'token = "example-not-a-real-token-0000000000"',
    "password: correcthorse",
    "TOKEN=abcdefgh1234",
    'password = "$uperSecret1"',
    // Only the beginning is a variable, or the name is none.
    "password=$ecretpass",
    "password: $P@ssw0rd",
    "password=$A-hunter2hunter2",
    "password=$ECRET123",
    ["password=$", "{X}hunter2hunter2"].join(""),
    "password: letmein(2024)",
    // A literal handed to a call, or kept for when there is none.
    'token = make_text("Abcdefgh1234")',
    'token = get_token("abcdefgh1234")',
    'token = join.parts("abcdefghijklmnopqrst12")',
    'token = bytes.fromhex("deadbeef00112233")',
    'token = os.environ.get("NAME", "correcthorse")',
    `token = os.environ.get("NAME") or "wJalrXUtnFEMI/${RANDOM}"`,
    `token = vault.get(\`${RANDOM}\`)`,
    // Beside it, on the next line, or too far along to tell.
    `token = os.environ["NAME"] # ${RANDOM}`,
    `token = get_token(\n  "${RANDOM}")`,
    `token = get_token(${"name, ".repeat(80)}"${RANDOM}")`,
    `{'token': ${RANDOM}}`,
    "{'password': correcthorse}",
    "authorization: Bearer abcdefgh1234",
    `token = os.environ["A"]; key = "AKIA${"A".repeat(16)}"`,
    // The value goes on: behind it, on the next line, or after a remark.
    `const token = process.env.TOKEN ||\n  "${RANDOM}";`,
    `const token = process.env.TOKEN\n  || "${RANDOM}";`,
    `const token = process.env.TOKEN // a remark\n\n  // more\n  ?? "${RANDOM}";`,
    `token = os.environ.get("NAME") or \\\n  "${RANDOM}"`,
    `token = vault.read()\n  .orElse("${RANDOM}")`,
    `f(token="$DEPLOY_TOKEN"\n  "${RANDOM}")`,
    `f(token=vault.read()\n  if x else "${RANDOM}")`,
    `f(\n  token=os.environ["A"]\n  if "A" in os.environ\n  else "${RANDOM}",\n)`,
    `f(token=os.environ["A"]\n  else b"${RANDOM}")`,
    `const token = process.env.TOKEN\n  as string ?? "${RANDOM}";`,
    `token = os.environ["A"]\n  .. "${RANDOM}"`,
    `PASSWORD=$DEPLOY_TOKEN,\\\n${RANDOM}`,
    `token = os.environ["A"]${"\n".repeat(60)}|| "${RANDOM}"`,
    // A bracket in quotes or in a remark closes nothing.
    `token = get_token(")",\n  "${RANDOM}")`,
    `token = get_token( # ),\n  "${RANDOM}")`,
    `token = get_token("\\"),",\n  "${RANDOM}")`,
    `token = $DEPLOY_TOKEN \\\n  ${RANDOM}`,
    "const token = process.env.TOKEN + correcthorse;",
    "token=$(whoami)correcthorse",
    'token = "$(whoami) correcthorse"',
    // One for when there is none, however it is written.
    'const token = process.env.TOKEN || "correcthorse";',
    'token = make_text(process.env.TOKEN || "correcthorse")',
    'token = make_text(a ? b : "correcthorse")',
    'token = os.environ.get("NAME", default="correcthorse")',
    'token = os.environ.get("NAME", b"correcthorse")',
    'token = ENV.fetch("NAME", "correcthorse")',
    'token = vault.read().orElse("correcthorse")',
    // One in short pieces.
    "private_key = Keypair.from_bytes([41,114,187,20])",
    'token = bytes.fromhex("9f 1c aa 4b")',
    'token = make_text(b"\\x9f\\x1c\\x4b")',
    'token = redeem.code("aB3-x9Q-7tZ-p2L")',
    'token = redeem.code("4821-9034-7716-0258")',
    'token = redeem.code("aB-xQ-tZ-pL")',
    // The first one is no secret, the second is.
    'token = os.environ["A"]\npassword = "Abcdefgh1234"',
  ]) {
    const { blocked, lines } = shownScript(`first()\n${line}\nlast()`);
    assert.deepEqual(blocked, ["credential"], line);
    assert.equal(lines[0]?.text, "[hidden: looks like a credential]");
  }
});

test("a text made to be slow is read in time", () => {
  const started = performance.now();
  for (const part of [
    "token=",
    "token=$(",
    "token=a.b(",
    "token=a.b() ",
    // Each of these is no credential, so that every one is looked at.
    'token=os.environ["A"]\n',
    '# token=os.environ["A"]\n',
    'token=os.environ["A"]\n\n\n\n\n\n\n\n',
    `${'token=os.environ["A"];'.repeat(16)}\n`,
    'token="$',
    "authorization: a ",
    "A",
    "ex\u0430",
    "\u0430 ",
    " ".repeat(9),
    "[U+0430]",
  ]) {
    const script = part.repeat(Math.ceil(99_000 / part.length));
    shownScript(script);
  }
  assert.ok(performance.now() - started < 3000);
});

test("what is on the page is text, in a numbered line and a name too", () => {
  const html = pageOf('a\n</li><button name="decision" value="allow">');
  assert.ok(html.includes("<li>&lt;/li&gt;&lt;button name=&quot;decision"));
  const named = { ...held, arguments: { "<b>x": "a\nb" } };
  assert.ok(heldPage(named, shownOf(named), 0).html.includes("&lt;b&gt;x"));
});

test("a mark in the text itself is not taken for the page's", () => {
  assert.equal(
    textOf("a [90 spaces] b [U+0430] c [1]"),
    "a [U+005B]90 spaces] b [U+005B]U+0430] c [1]"
  );
});

test("a value of lookalikes alone is marked, and so are signs that pass for others", () => {
  assert.equal(
    textOf("\u0455\u0441\u043E\u0440\u0435"),
    "\u0455[U+0455]\u0441[U+0441]\u043E[U+043E]\u0440[U+0440]\u0435[U+0435]"
  );
  assert.equal(
    textOf("open \u{A4D0}\u{A4F0}"),
    "open \u{A4D0}[U+A4D0]\u{A4F0}[U+A4F0]"
  );
  assert.equal(textOf("if (env\u01C3=PROD)"), "if (env\u01C3[U+01C3]=PROD)");
  assert.equal(textOf("rm\u037E a"), "rm\u037E[U+037E] a");
  assert.equal(
    textOf("\u4F60\u597D\uFF0C\u4E16\u754C\uFF01"),
    "\u4F60\u597D\uFF0C\u4E16\u754C\uFF01"
  );
  // Everyday words of a text that is plainly Russian.
  const russian = "Открой Zoom с утра, а потом у нас обед";
  assert.equal(textOf(russian), russian);
});

test("a text inside a list or an object is marked as one of its own", () => {
  const { lines } = shownOf({
    ...held,
    arguments: { to: ["Привет\nмир", "ex\u0430mple"] },
  });
  assert.equal(
    lines[0]?.text,
    '[\n  "Привет\\nмир",\n  "ex\u0430[U+0430]mple"\n]'
  );
});

test("line breaks at the start are lines, and others are said to start one elsewhere", () => {
  assert.equal(textOf("\n\na\nb"), "\n\na\nb");
  assert.match(pageOf("\n\na\nb"), /\(4 lines, /u);
  assert.match(pageOf("a\nb\n\n"), /\(2 lines, 5 characters\)/u);
  assert.deepEqual(said("// a remark\rrun()"), ["break", "unseen"]);
  assert.deepEqual(said("move(\u05D0, \u05D2)"), ["right_to_left"]);
});

test("the marks count against the size a page may have", () => {
  const { blocked } = shownScript("x\u0430".repeat(49_500));
  assert.deepEqual(blocked, ["cut"]);
});

test("a lookalike word on a line of its own is marked, whatever the lines around it are written in", () => {
  assert.equal(
    textOf("# удалить старые\nrm -r \\\n\u0455\u0441\u043E"),
    "# удалить старые\nrm -r \\\n\u0455[U+0455]\u0441[U+0441]\u043E[U+043E]"
  );
  // Beside our letters in a line that is plainly Russian a longer one is marked, a short one is not.
  assert.equal(
    textOf("удалить scope \u0455\u0441\u043E \u0441"),
    "удалить scope \u0455[U+0455]\u0441[U+0441]\u043E[U+043E] \u0441"
  );
  assert.equal(
    textOf("\u043A\u0435\u0443=1"),
    "\u043A[U+043A]\u0435[U+0435]\u0443[U+0443]=1"
  );
});

test("a dash, a slash or a colon that is another sign is marked beside any writing", () => {
  assert.equal(
    textOf("rm \uFF0Dr \uFF0Fdata # \u4F60\u597D"),
    "rm \uFF0D[U+FF0D]r \uFF0F[U+FF0F]data # \u4F60\u597D"
  );
  assert.equal(
    textOf("rm \u2013r \u29F8data\uA789x"),
    "rm \u2013[U+2013]r \u29F8[U+29F8]data\uA789[U+A789]x"
  );
  const prose = "Monday\u2013Friday, 9\u201317 \u2013 or later";
  assert.equal(textOf(prose), prose);
});

const upTo = (length: number) =>
  'token = os.environ["A"] # '.padEnd(length, "word ");
test("a line is only looked at up to a length, and a list hides what the page can show", () => {
  assert.deepEqual(shownScript(upTo(400)).blocked, []);
  assert.deepEqual(shownScript(upTo(401)).blocked, ["credential"]);
  assert.equal(isCredential('token = os.environ["DEPLOY_TOKEN"]'), true);
});

test("spaces in a value's name are counted like those in a value", () => {
  const name = `a${" ".repeat(20)}b`;
  const { lines } = shownOf({ ...held, arguments: { [name]: "x" } });
  assert.equal(lines[0]?.name, '"a [20 spaces] b"');
});
