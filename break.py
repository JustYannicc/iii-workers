"""Takes one guard out at a time; each has to make a test fail."""
import subprocess, sys
K = 'ade/web/src/components/chat/pasted-keys/use-pasted-keys.tsx'; S = 'ade/web/src/lib/pasted-keys/store.ts'
R = 'harness/ui/src/ask/secret/SecretRequestCard.tsx'
ADE = ('ade/web', ['src/lib/pasted-keys', 'src/components/chat/Composer.pasted-keys.test.tsx']); UI = ('harness/ui', ['src/ask/secret.test.tsx'])
C = 'ade/web/src/components/chat/pasted-keys/PastedKeys.tsx'; H = 'harness/ui/src/ask/secret/SecretRequestParts.tsx'
N = 'mcp-client/ui/src/sign-in-call.ts'; Q = 'mcp-client/ui/src/SignInCall.tsx'; MCP = ('mcp-client/ui', ['tests/sign-in-call.test.tsx'])
CASES = [
 ('loses the words beside a key in Firefox', K, "Object.defineProperty(event, 'clipboardData', { value: rest })", '', ADE),
 ('offers keeping to an agent that cannot ask', C, '{canKeep !== false ? (\n          <Button', '{true ? (\n          <Button', ADE),
 ('calls one key two', S, 'seen.has(name) && seen.get(name) !== value', 'seen.has(name)', ADE),
 ('does not tell an open card of a kept key', K, "    tellSecretCards(shell.current?.closest('[data-chat-session-id]'))\n", '', ADE),
 ('an open card does not ask again', R, 'return onKeptKeys(formRef.current, () => askChat())', '', UI),
 ('says the person typed it', R, " && !filledIn.includes(name)", '', UI),
 ('fills again what was emptied', R, " && value !== given.current.get(name)", '', UI),
 ('loses the second name of a key', S, '(!named || name === key.name)', 'true', ADE),
 ('says no before it is known', 'ade/web/src/lib/pasted-keys/card.ts', 'if (chat.functions.length === 0) return null', '', ADE),
 ('a card takes what is pasted as text', H, 'if (Date.now() < asTextUntil.current) return', '', UI),
 ('sends with an undecided key', K, 'if (pending.length === 0) return false', 'if (pending.length >= 0) return false', ADE),
 ('gives a key to another chat', K, 'if (card.sessionId !== sessionId) return', '', ADE),
 ('ignores paste as text', K, "|| asText) return", ") return", ADE),
 ('catches keys nobody can ask for', K, "if (!enabled || ", "if (", ADE),
 ('keeps a saved key', K, "return forgetKept(sessionId, card.names)", "return", ADE),
 ('keeps a key for good', S, 'export const KEPT_MS = 60 * 60 * 1000', 'export const KEPT_MS = 60 * 60 * 1000\nconst LONGER = 9e9', ADE, 'Date.now() + KEPT_MS', 'Date.now() + LONGER'),
 ('keeps two keys of one name', C, 'disabled={!canKeep || doubled.size > 0}', 'disabled={!canKeep}', ADE),
 ('asks for open fields too', R, 'const hidden = inputs.filter((input) => input.secret)', 'const hidden = inputs', UI),
 ('says it is that key after a change', R, '    setFilledIn([])\n    setValues(next)\n', '    setValues(next)\n', UI),
 ('does not tell the chat it was saved', R, "tellChat(formRef.current, { sessionId, names, state: 'saved' })", '', UI),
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
 ('a sign-in that ran out stays under way', N, 'server.login?.pending && server.login.expires_at > Date.now()', 'server.login?.pending', MCP),
 ('nobody looks when it runs out', N, 'ends = setTimeout(() => set({}), nextEnd - Date.now())', 'ends = undefined', MCP),
 ('a second pane takes the calls along', N, 'const here = { ...call }', 'const here = [...calls].find((each) => each.id === call.id) ?? { ...call }', MCP),
 ('Traces points at another call', N, 'call.chat || call.id', 'call.chat', MCP),
 ('goes on listening', N, 'for (const off of offs) off()', '', MCP),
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
