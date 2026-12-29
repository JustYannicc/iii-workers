import os,pty,sys,json,base64,fcntl,termios,struct,threading,signal
cols,rows=int(sys.argv[1]),int(sys.argv[2])
pid,fd=pty.fork()
if pid==0:
    import time; time.sleep(.1)
    os.environ['TERM']='xterm-256color'; os.execvp(sys.argv[3],sys.argv[3:])
size=lambda c,r: fcntl.ioctl(fd,termios.TIOCSWINSZ,struct.pack('HHHH',r,c,0,0))
size(cols,rows)
def out():
    while True:
        try: d=os.read(fd,8192)
        except OSError: d=b''
        if not d: break
        print(base64.b64encode(d).decode(),flush=True)
    print('EOF',flush=True); os._exit(0)
threading.Thread(target=out,daemon=True).start()
for line in sys.stdin:
    m=json.loads(line)
    if 'data' in m: os.write(fd,base64.b64decode(m['data']))
    else: size(m['cols'],m['rows'])
os.kill(pid,signal.SIGKILL)
