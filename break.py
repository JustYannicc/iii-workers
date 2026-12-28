"""Takes one guard out at a time; each has to make a test fail."""
import subprocess, sys
K = 'ade/web/src/components/chat/pasted-keys/use-pasted-keys.tsx'; S = 'ade/web/src/lib/pasted-keys/store.ts'
R = 'harness/ui/src/ask/secret/SecretRequestCard.tsx'
ADE = ('ade/web', ['src/lib/pasted-keys', 'src/components/chat/Composer.pasted-keys.test.tsx']); UI = ('harness/ui', ['src/ask/secret.test.tsx'])
C = 'ade/web/src/components/chat/pasted-keys/PastedKeys.tsx'; H = 'harness/ui/src/ask/secret/SecretRequestParts.tsx'
N = 'mcp-client/ui/src/sign-in-call.ts'; Q = 'mcp-client/ui/src/SignInCall.tsx'; MCP = ('mcp-client/ui', ['tests/sign-in-call.test.tsx'])
D = 'ade/web/src/components/chat/pasted-keys/AddSecretDialog.tsx'; P = 'ade/web/src/components/chat/lexical/SlashCommandsPlugin.tsx'
CASES = [
 ('offers it where nobody can ask', K, "enabled && sessionId !== '' ? () => setAdding(sessionId) : undefined", '() => setAdding(sessionId)', ADE),
 ('leaves /secret in the message', P, 'textNodeContainingQuery?.remove()\n', '', ADE),
 ('takes a name twice', D, 'filled && wanted !== \'\' && problem === null', "filled && wanted !== ''", ADE),
 ('loses line breaks', D, 'if (several) event.preventDefault()', '', ADE),
 ('writes the value into the page', D, "type=\"password\"\n", 'type="password"\n              value={field.current?.value ?? \'\'}\n', ADE),
 ('keeps NAME= with the value', D, 'secretIn(typed, whole).value)', 'typed)', ADE),
 ('names nothing in the message', K, "            refer([name], insert)\n", '', ADE),
 ('writes it at the end, not at the caret', K, 'refer([name], insert)', 'refer([name])', ADE),
 ('stays open for an agent that cannot ask', K, 'adding === sessionId && enabled !== false ?', 'adding === sessionId ?', ADE, 'if (adding !== null && enabled === false) setAdding(null)', ''),
 ('leaves the value in the field', D, "      input.value = ''\n", '', ADE),
 ('cuts the spaces at its ends', D, "const typed = field.current?.value ?? ''", "const typed = field.current?.value.trim() ?? ''", ADE),
 ('takes a dropped text of several lines', D, 'onDrop={(event) => takeText(event, event.dataTransfer)}', '', ADE),
 ('comes back by itself', K, 'if (adding !== null && enabled === false) setAdding(null)', '', ADE),
 ('leaves part of a password as the name', D, 'if (!nameEdited) setName(secret.name)', 'if (!nameEdited && secret.name) setName(secret.name)', ADE),
 ('keeps all of the next one too', D, '    setWhole(false)\n', '', ADE),
 ('drops a comment without a word', D, "secret.comment ? ', without the comment behind it' : ''", "''", ADE),
 ('replaces without a word', D, '{replaces ? (', '{false ? (', ADE),
]
MCP_CASES = [
 ('claims every MCP call', Q, "asked.has(serverOf(functionId) ?? '')", 'serverOf(functionId) !== null', MCP),
 ('offers it under every call', N, 'if (now.waiting.has(id)) return', 'if (false) return', MCP),
 ('a later call takes a sign-in away', N, 'call.id === holds || (before.id !== holds && before.createdAt <= call.createdAt)', 'before.createdAt <= call.createdAt', MCP),
 ('two chats sign in at once', N, 'underWay.has(name) && underWay.get(name) !== id', 'false', MCP),
 ('an old read sets it back', N, 'if (mine < applied) return', '', MCP),
 ('offers a sign-in that is another worker\'s', N, 'server.manual === false', 'false', MCP),
 ('reads for every line of a log', N, "if (kind !== 'stderr' && kind", "if (kind", MCP),
 ('forgets the servers when a read fails', N, '      // The worker is away or the read was lost: what stands stays.\n', '      set({ servers: [] })\n', MCP),
 ('leaves the renderer behind', Q, '    stop()\n    off()\n', '    stop()\n', MCP),
]
if sys.argv[1:] == ['mcp']: CASES = MCP_CASES
for folder, tests in {(f, tuple(t)) for _, _, _, _, (f, t), *_ in CASES}:
    # Red without a break, they'd "catch" everything.
    if subprocess.run(['node', 'node_modules/vitest/vitest.mjs', 'run', *tests], cwd=folder).returncode: sys.exit('red before anything was broken')
survived = []
for name, path, a, b, (folder, tests), *more in CASES:
    whole = open(path).read(); s = whole; pairs = [(a, b)] + ([tuple(more)] if more else [])
    for x, y in pairs:
        assert s.count(x) == 1, (name, s.count(x)); s = s.replace(x, y)
    open(path, 'w').write(s)
    r = subprocess.run(['node', 'node_modules/vitest/vitest.mjs', 'run', *tests], cwd=folder, capture_output=True, text=True)
    open(path, 'w').write(whole)
    print(('caught  ' if r.returncode else 'SURVIVED'), name, flush=True)
    if not r.returncode: survived.append(name)
sys.exit(1 if survived else 0)
