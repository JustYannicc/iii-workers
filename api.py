# A made-up Anthropic API. What the model "does" is picked from the newest user text.
import json,sys,threading,time,itertools
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
LOG=open(sys.argv[2],'a',buffering=1); n=itertools.count()
def texts(m):
    c=m['content']
    return [c] if isinstance(c,str) else [b.get('text','') for b in c if b['type']=='text']
class H(BaseHTTPRequestHandler):
    protocol_version='HTTP/1.1'
    def log_message(self,*a): pass
    def js(self,o,code=200):
        b=json.dumps(o).encode(); self.send_response(code); self.send_header('content-type','application/json'); self.send_header('content-length',str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_GET(self): self.js({'data':[]})
    do_HEAD=do_GET
    def do_POST(self):
        body=json.loads(self.rfile.read(int(self.headers.get('content-length',0))) or b'{}')
        if 'count_tokens' in self.path: return self.js({'input_tokens':10})
        if not self.path.startswith('/v1/messages'): return self.js({})
        ms=body.get('messages',[]); tools=[t.get('name') for t in body.get('tools',[])]
        users=[m for m in ms if m['role']=='user']; last=users[-1] if users else {'content':''}
        all_t=[t for m in ms for t in texts(m) if '<system-reminder>' not in t]
        lt=[t for t in texts(last) if '<system-reminder>' not in t]
        res=[b for b in last['content'] if isinstance(b,dict) and b['type']=='tool_result'] if not isinstance(last['content'],str) else []
        main='Bash' in tools
        LOG.write(json.dumps({'whole':json.dumps(ms) if main else '','t':time.time(),'main':main,'model':body.get('model'),'ua':self.headers.get('user-agent'),'app':self.headers.get('x-app'),'sess':self.headers.get('x-claude-code-session-id'),'effort':body.get('output_config'),'n':len(ms),'texts':[x[:90] for x in all_t if x][-6:],'last':[x[:200] for x in lt],'results':[str(b.get('content'))[:160] for b in res],'sys0':str(body.get('system'))[:260]})+'\n')
        out=('text','ok')
        cmd=(lt or [''])[-1].strip()
        W=('RUN ','BG ','ASK','LIMIT','WAKE','AGENT'); res=[] if cmd.startswith(W) or 'interrupted by user' in ' '.join(lt) else res
        if main and not res:
            if cmd.startswith('RUN '): out=('tool','Bash',{'command':cmd[4:],'description':'made-up'})
            elif cmd.startswith('READ '): out=('tool','Read',{'file_path':cmd[5:]})
            elif cmd.startswith('SUB WORK'): out=('tool','Bash',{'command':'touch made','description':'made-up'})
            elif cmd.startswith('MCP'): out=('tool','mcp__things__make',{})
            elif cmd.startswith('BG '): out=('tool','Bash',{'command':cmd[3:],'description':'made-up','run_in_background':True})
            elif cmd.startswith('AGENT'): out=('tool','Agent' if 'Agent' in tools else 'Task',{'description':'made-up','prompt':'SUB WORK','subagent_type':'general-purpose'})
            elif cmd.startswith('ASK'): out=('tool','AskUserQuestion',{'questions':[{'question':'Rye or spelt?','header':'Flour','multiSelect':False,'options':[{'label':'Rye','description':'dark'},{'label':'Spelt','description':'light'}]}]})
            elif cmd.startswith('WAKE'): out=('tool','ScheduleWakeup',{'delaySeconds':60,'prompt':'made-up wake','reason':'try'})
            elif cmd.startswith('LIMIT'): 
                self.send_response(429); b=b'{"type":"error","error":{"type":"rate_limit_error","message":"made-up limit"}}'
                for k,v in {'content-type':'application/json','content-length':str(len(b)),'anthropic-ratelimit-unified-status':'rejected','anthropic-ratelimit-unified-reset':str(int(time.time())+7200),'anthropic-ratelimit-unified-representative-claim':'five_hour'}.items(): self.send_header(k,v)
                self.end_headers(); self.wfile.write(b); return
            else: out=('text','heard: '+cmd[:60])
        elif res: out=('text','done after tool; also heard: '+' | '.join(lt)[:80])
        self.send_response(200); self.send_header('content-type','text/event-stream'); self.send_header('connection','close'); self.end_headers()
        def ev(t,**k): self.wfile.write(f'event: {t}\ndata: {json.dumps({"type":t,**k})}\n\n'.encode()); self.wfile.flush()
        i=next(n)
        try:
            ev('message_start',message={'id':f'msg_{i}','type':'message','role':'assistant','model':body.get('model'),'content':[],'stop_reason':None,'stop_sequence':None,'usage':{'input_tokens':100,'output_tokens':1}})
            if out[0]=='text':
                ev('content_block_start',index=0,content_block={'type':'text','text':''}); ev('content_block_delta',index=0,delta={'type':'text_delta','text':out[1]}); ev('content_block_stop',index=0)
            else:
                ev('content_block_start',index=0,content_block={'type':'tool_use','id':f'toolu_{i}','name':out[1],'input':{}}); ev('content_block_delta',index=0,delta={'type':'input_json_delta','partial_json':json.dumps(out[2])}); ev('content_block_stop',index=0)
            ev('message_delta',delta={'stop_reason':'end_turn' if out[0]=='text' else 'tool_use','stop_sequence':None},usage={'output_tokens':5}); ev('message_stop')
        except BrokenPipeError: pass
        self.close_connection=True
ThreadingHTTPServer(('127.0.0.1',int(sys.argv[1])),H).serve_forever()
