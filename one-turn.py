"""One isolated ACP turn. Run only in the runner's loopback network namespace."""
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
from importlib import import_module
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

agent, exe = sys.argv[1:]
root = Path(tempfile.mkdtemp(dir=Path.cwd()))
workspace = root / 'workspace'
workspace.mkdir()
env = dict(HOME=str(root), PATH=os.environ['PATH'], TMPDIR=str(root), NO_PROXY='127.0.0.1',
           III_ENGINE_WS_URL='ws://127.0.0.1:9', III_URL='ws://127.0.0.1:9',
           III_ENGINE_URL='ws://127.0.0.1:9', III_GATEWAY_WORD='runner-example-only',
           GROK_DISABLE_AUTOUPDATER='1', FACTORY_DROID_AUTO_UPDATE_ENABLED='false')
version = subprocess.check_output([exe, '--version'], env=env, cwd=workspace, text=True, timeout=20).strip()
print(agent, version, flush=True)
if agent == 'grok' and not re.search(r'\bgrok 2\.\d+\.\d+\b', version):
    sys.exit('This is not Grok Build 2.x.')
url='http://127.0.0.1:18080/v1'
args = import_module(agent).launch(root,env,url)

calls = []
class Gateway(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass
    def do_GET(self):
        calls.append(False)
        self.send_error(404)
    def do_POST(self):
        index = len(calls)
        calls.append(False)
        body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        valid = self.path == '/v1/chat/completions' and body.get('model') == 'm' and (
            self.headers.get('Authorization') == 'Bearer '+env['III_GATEWAY_WORD']
            or self.headers.get('x-api-key') == env['III_GATEWAY_WORD'])
        calls[index] = valid
        print('Gateway received model and authorization:', valid, flush=True)
        if not valid:
            self.send_error(400)
            return
        parts = {'role':'assistant','content':'Hello from the example gateway.'}
        def answer(choice):
            return json.dumps(dict(id='test',created=1,model='m',object='chat.completion.chunk'
                   if body.get('stream') else 'chat.completion',choices=[dict(index=0,**choice)]))
        if body.get('stream'):
            data = ''.join('data: '+answer(c)+'\n\n' for c in [
                dict(delta=parts,finish_reason=None),dict(delta={},finish_reason='stop')])+'data: [DONE]\n\n'
        else:
            data = answer(dict(message=parts,finish_reason='stop'))
        self.send_response(200)
        self.send_header('Content-Type','text/event-stream' if body.get('stream') else 'application/json')
        self.end_headers()
        self.wfile.write(data.encode())

gateway=ThreadingHTTPServer(('127.0.0.1',18080),Gateway)
threading.Thread(target=gateway.serve_forever,daemon=True).start()
messages=[]
def report_auth(line):
    if re.search(r'log[ -]?in|sign[ -]?in|authenticat|factory_api_key|api key|unknown (argument|option)|invalid (argument|value)', line, re.I):
        print("CLI:", line.replace(env['III_GATEWAY_WORD'],'[word]')[:600],flush=True)

def ask(i,method,**params):
    def send(data):
        proc.stdin.write(json.dumps(dict(jsonrpc='2.0',**data))+'\n')
        proc.stdin.flush()
    send(dict(id=i,method=method,params=params))
    for line in proc.stdout:
        if not line.startswith('{'):
            report_auth(line.strip())
            continue
        obj=json.loads(line)
        if 'jsonrpc' not in obj:
            report_auth(str(obj.get('result',obj.get('message',''))))
            continue
        if 'method' in obj:
            if 'id' in obj:
                send(dict(id=obj['id'],error={'code':-32601,'message':'Unavailable'}))
            update=obj.get('params',{}).get('update',{})
            if update.get('sessionUpdate') == 'agent_message_chunk':
                messages.append(update.get('content',{}).get('text',''))
        elif obj.get('id')==i:
            if 'error' in obj:
                why=obj['error'].get('message','No message')
                print(method,'refused:',why.replace(env['III_GATEWAY_WORD'],'[word]')[:600],flush=True)
                sys.exit(1)
            return obj['result']
    sys.exit('Process ended during '+method)

with open(root/'stderr','w') as log:
    proc=subprocess.Popen([exe,*args],env=env,cwd=workspace,stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE,stderr=log,text=True)
    try:
        init=ask(1,'initialize',protocolVersion=1,clientCapabilities={})
        if agent=='grok' and any(m['id']=='xai.api_key' for m in init.get('authMethods',[])):
            ask(2,'authenticate',methodId='xai.api_key',_meta={'headless':True})
        opened=ask(3,'session/new',cwd=str(workspace),mcpServers=[])
        for option in opened.get('configOptions',[]):
            if option.get('category')=='model':
                print('Model confirmed:',option.get('currentValue') in ['trial','custom:trial'])
        result=ask(4,'session/prompt',sessionId=opened['sessionId'],prompt=[dict(type='text',text='Say hello.')])
        reply=''.join(messages)
        report_auth(reply)
        if result.get('stopReason') != 'end_turn' or not calls or not all(calls):
            sys.exit('No completed turn through the test gateway.')
        if 'Hello from the example gateway.' not in reply:
            sys.exit('Missing test gateway reply.')
        print('Gateway turn completed')
    finally:
        try:
            proc.stdin.close()
        except BrokenPipeError:
            pass
        try:proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.terminate()
            proc.wait(timeout=5)
        for line in (root/'stderr').read_text(errors='replace').splitlines():
            report_auth(line)
        gateway.shutdown()
        gateway.server_close()
if not calls or not all(calls):
    sys.exit("Missing or unexpected gateway request during the run.")
