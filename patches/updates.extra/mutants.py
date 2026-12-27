import glob, os, re, subprocess, sys
D=os.getcwd()
C=D+'/src/components/chat/'
R,H,L='update-folds.ts','use-update-folds.ts','MessageList.tsx'
M=[
('limit 400 instead of 120',R,'UPDATE_MAX_CHARS = 120','UPDATE_MAX_CHARS = 400'),
('first update after a silent run folds',R,'run = startRun(answered)','run = startRun(true)'),
("the person's message ends nothing",R,"        answered = false\n        earlier = []\n        waiting = []\n","        waiting = []\n"),
('a progress note counts as a reply',R,"      if (isNote(m, messages[index + 1])) return\n",""),
('the running turn counts',R,'if (idle || run.ended) endRun()','endRun()'),
('a question changes nothing',R,"        run.wake = false\n        answered = false\n        earlier = []\n",""),
('changed files fold',R,"        FILE_CHANGE_RE.test(m.functionId) ||\n",""),
('approvals fold',R,"        m.pendingApproval ||\n",""),
('failures and stops fold',R,"if (!quiet) run.stays = true","void quiet"),
('cut-off replies count',R,"m.stopReason === 'error' || m.stopReason === 'aborted'","false"),
('pictures fold',R,"    !reply.pictures?.length &&\n    !IMAGE_RE.test(reply.content)\n","    true\n"),
('waiting checks stay behind',R,"run.ids.push(...waiting, m.id)","run.ids.push(m.id)"),
('key not kept',R,"keys.find((key) => knownKeys.has(key)) ?? keys[0]","keys[0]"),
('a landing opens nothing',H,"if (landing) setOpened(withLine(opened, landing, true))","void landing"),
('touched rows fold',H,"(reading || touched.has(key))","reading"),
('always on',H,"const enabled = useFoldUpdates()","useFoldUpdates(); const enabled = true"),
('header of a folded reply lost',L,"messages.filter((m) => !hiddenUpdates.has(m.id))","messages"),
]
tests=['update-folds.test.ts','MessageList.update-folds.test.tsx']
def clean():
    for f in glob.glob(C+'zz*'): os.remove(f)
try:
    for n,(name,f,a,b) in enumerate([('no change',R,'','')]+M):
        p=f'zz{n:02d}-'
        for x in [R,H,L]+tests:
            s=open(C+x).read()
            if x==f and a:
                assert s.count(a)==1,(name,s.count(a)); s=s.replace(a,b)
            for m in ['update-folds','use-update-folds','MessageList']:
                s=s.replace(f"from './{m}'",f"from './{p}{m}'")
            open(C+p+x,'w').write('// @ts-nocheck\n'+s if not s.startswith('// @vitest') else s)
    out=subprocess.run(['node_modules/.bin/vitest','run','--maxWorkers=4','src/components/chat/zz'],cwd=D,capture_output=True,text=True)
    t=re.sub(r'\x1b\[[0-9;]*m','',out.stdout+out.stderr)
finally: clean()
open('/tmp/pictures/out.txt','w').write(t)
fails=set(re.findall(r'FAIL\s+src/components/chat/zz(\d\d)-(\S+) > (.*)',t))
for n,name in enumerate(['no change']+[m[0] for m in M]):
    f=sorted(x[2] for x in fails if int(x[0])==n)
    print(f'{n:2d} {name}: {len(f)} red'); [print('     ',x) for x in f]
print('\n'.join(l for l in t.splitlines() if re.search(r'^\s+(Test Files|Tests) ',l)))

red=lambda n: any(int(x[0])==n for x in fails)
bad=[n for n in range(1,len(M)+1) if not red(n)]
print('no test notices:',[M[n-1][0] for n in bad]); sys.exit(1 if bad or red(0) else 0)
