# puts a log into every change of the list's state and into the check after a fold
p='src/components/chat/MessageList.tsx'; s=open(p).read()
def r(a,b):
    global s
    assert s.count(a)==1,(s.count(a),a); s=s.replace(a,b)
r("    tailStateRef.current = next\n","    console.log('SPY state', tailStateRef.current, '->', next, 'room', roomBelowRef.current, new Error().stack?.split('\\n').slice(2, 5).map((l) => l.trim().slice(0, 90)).join(' | '))\n    tailStateRef.current = next\n")
r("      const added = room - (roomBelowRef.current ?? room)\n","      const added = room - (roomBelowRef.current ?? room)\n      console.log('SPY check', JSON.stringify({ room, resting: roomBelowRef.current, added, distance: tailDistanceFromBottom(container), state: tailStateRef.current }))\n")
r("  const holdPlace = useCallback(() => {\n","  const holdPlace = useCallback(() => {\n    console.log('SPY hold', tailStateRef.current)\n")
open(p,'w').write(s)
