"""Breaks one behaviour at a time and expects the tests to notice: mutate.py ide|secrets, run in the worker's folder."""
import re, subprocess, sys

IDE = [
    ("the value is not put into the environment", "src/exec/secret_env.rs", "command.env(&variable.name, &variable.value);", "let _ = (&variable.name, &variable.value);"),
    ("output is not scrubbed", "src/exec/scrub.rs", "        if self.scrubbers.is_empty() {\n            return Cow::Borrowed(bytes);", "        if self.scrubbers.is_empty() || !bytes.is_empty() {\n            return Cow::Borrowed(bytes);"),
    ("env refuses nothing new", "src/exec/policy.rs", "!switches_off(key, reason, value)", "reason.is_empty() && !switches_off(key, reason, value)"),
    ("env lets no switch-off value through", "src/exec/policy.rs", "!switches_off(key, reason, value)", "(!reason.is_empty() || !switches_off(key, reason, value))"),
    ("the live view shows what waits as it is", "src/exec/scrub.rs", "view.advance(true)", "std::mem::take(&mut view.pending)"),
    ("a saved secret is taken for one of one use", "src/exec/secret_env.rs", 'if !is("once") {', 'if !is("once") && open {'),
    ("a stopped call reads on", "src/exec/secret_env.rs", "if stopped() {", "if stopped() && values.len() > 99 {"),
    ("the core limit stays", "src/exec/secret_env.rs", "if libc::setrlimit(libc::RLIMIT_CORE, &limit) == -1 {", "if size > 9 && libc::setrlimit(libc::RLIMIT_CORE, &limit) == -1 {"),
    ("a crash service may get the program", "src/exec/secret_env.rs", "hard == 0 && !raise()", "hard == 9 && !raise()"),
    ("a reserved job can't be stopped", "src/jobs.rs", "    let stop = reserved.get_mut(id)?;\n", "    let stop = reserved.get_mut(id).filter(|_| id.is_empty())?;\n"),
    ("the command isn't named to the secrets worker", "src/exec/secret_env.rs", 'json!({ "ref": self.reference, "for": self.identity })', 'json!({ "ref": self.reference, "for": self.identity["var"] })'),
    ("an unreadable core pattern is fine", "src/exec/secret_env.rs", "Some('@') | None => true,", "None => false,\n        Some('@') => true,"),
    ("env and stdin may be added", "src/exec/secret_env.rs", "if self.has_stdin || self.env.is_some_and(|env| !env.is_empty()) {", "if self.has_stdin && self.env.is_some_and(|env| env.is_empty()) {"),
    ("an open value counts as hidden", "src/exec/secret_env.rs", 'let open = is("open");', 'let open = is("open") && !is("once");'),
]
SECRETS = [
    ("a value stays after it is read", "src/once/file.rs", "        self.used = true;\n        self.sealed = None;\n", ""),
    ("the file isn't saved without it", "src/store/once.rs", "        file.save(&path)?;\n        Ok(taken)", "        Ok(taken)"),
    ("any purpose will do", "src/once/file.rs", "if !agreed {", "if !agreed && self.used {"),
    ("any worker may read it", "src/once/file.rs", "let refusal = if !admitted {", "let refusal = if !admitted && forgotten {"),
    ("time never runs out", "src/once/file.rs", "        now >= self.expires_at\n", "        now < 0 && now >= self.expires_at\n"),
    ("a one-use value looks like a saved one", "src/functions.rs", "        once: true,\n", "        once: false,\n"),
    ("a failed save wakes nobody", "src/store/once.rs", "        self.once_changed.notify_one();\n        written?;\n", "        written?;\n        self.once_changed.notify_one();\n"),
    ("a lost key is replaced while a value waits", "src/store/once.rs", "is_ok_and(|file| file.waits(now_ms()))", "is_ok_and(|file| !file.waits(now_ms()) && file.waits(0))"),
    ("a request is known for ever", "src/once/file.rs", "        now < self.expires_at.saturating_add(KNOWN_AFTER_MS)\n", "        now < self.expires_at.saturating_add(KNOWN_AFTER_MS * 9)\n"),
    ("a forgotten request can still be saved", "src/store/once.rs", "        file.admit(&request.request_id, now)?;\n", ""),
]
HARNESS = [
    ("an earlier card with the same words counts", "src/ask_store.rs", "                !closed_without_message(card)\n", "                !closed_without_message(card) || card.settled_at.is_some()\n"),
    ("one that a message closed doesn't count", "src/ask_store.rs", "    entry.answers.is_some() || entry.outcome == Some(Outcome::Withdrawn)\n", "    !entry.is_open()\n"),
    ("waiting pictures are not counted", "src/ask_store.rs", "if waiting + bytes > MAX_WAITING_IMAGE_BYTES {", "if waiting * 0 + bytes > MAX_WAITING_IMAGE_BYTES {"),
    ("a card opened again may take other files", "src/ask_store.rs", "        && entry.takes_files == takes_files(req, deliver_to)\n", ""),
    ("time up: forgotten only once told", "src/ask_store.rs", "        secret::let_go(deps, &next);\n        deliver_once(deps, next).await?;", "        deliver_once(deps, next).await?;"),
    ("declined: forgotten only once told", "src/ask_store.rs", "            secret::let_go(deps, &next);\n            deps.ask_timers", "            deps.ask_timers"),
    ("a restart skips a card whose end was not told", "src/ask_store/secret.rs", "if entry.settled_at.is_some_and(|at| at <= day_ago) {", "if entry.settled_at.is_none_or(|at| at <= day_ago) {"),
    ("a restart skips an answered card of an archived chat", "src/ask_store/secret.rs", "        if entry.outcome != Some(Outcome::Answered) {\n            return;\n        }\n    }\n", "        return;\n    }\n"),
    ("the stop's own time closes the card", "src/functions/stop.rs", "Closing::Stopped { asked_at };\n", "Closing::Stopped { asked_at: asked_at.min(noted_at) };\n"),
]
name = sys.argv[1]
mutants, tests = {"ide": (IDE, ["--lib", "--test", "secret_env"]), "secrets": (SECRETS, ["--", "--include-ignored"]),
    "harness": (HARNESS, ["--lib", "--", "ask_store", "a_stop_closes_the_card", "a_second_open_of"])}[name]


def run():
    try:
        done = subprocess.run(["cargo", "test", "--locked", "--no-fail-fast", *tests], capture_output=True, text=True, timeout=900)
    except subprocess.TimeoutExpired:
        return 1, [], "it hangs"
    out = done.stdout + done.stderr
    return done.returncode, sorted(set(re.findall(r"^test (\S+) \.\.\. FAILED", out, re.M))), out


code, failed, out = run()
print("as it is:", "green" if code == 0 else f"RED {failed}", flush=True)
if code:
    print(out[-4000:])
    sys.exit(1)
bad = 0
for what, path, old, new in mutants:
    text = open(path).read()
    if text.count(old) != 1:
        print(f"WRONG  {what}: found {text.count(old)} times in {path}", flush=True)
        bad += 1
        continue
    open(path, "w").write(text.replace(old, new))
    try:
        code, failed, out = run()
    finally:
        open(path, "w").write(text)
    if failed:
        print(f"caught {what}: {len(failed)}, " + ", ".join(failed[:6]), flush=True)
    else:
        bad += 1
        print(f"WRONG  {what}: " + ("no test fails" if code == 0 else "does not compile\n" + out[-2500:]), flush=True)
sys.exit(1 if bad else 0)
