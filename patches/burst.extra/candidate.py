p='src/components/chat/MessageList.tsx'
s=open(p).read()
a="  const virtualItems = windowed ? virtualizer.getVirtualItems() : null\n"
assert s.count(a)==1
s=s.replace(a,a+"""  useLayoutEffect(() => {
    if (tailStateRef.current === 'following') takeHeights()
  })
""")
open(p,'w').write(s)
