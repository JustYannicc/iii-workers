# The two rules for the edge of a message's text, asked in the other order.
p='ade/web/src/components/chat/conversation-design.css'; s=open(p).read()
for side in ('first','last'):
    a=f':not([data-markdown] :not(:{side}-child) *)'; assert s.count(a)==1,(side,s.count(a))
    s=s.replace(a,f':not(:is([data-markdown] *):not(:{side}-child) *)')
open(p,'w').write(s)
