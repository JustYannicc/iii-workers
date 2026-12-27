import glob, os, re, subprocess, sys
D=os.getcwd()
C=D+'/src/components/chat/'
R,F,H,L='update-folds.ts','turn-folds.ts','use-folds.ts','MessageList.tsx'
M=[
('limit 400 instead of 120',R,'UPDATE_MAX_CHARS = 120','UPDATE_MAX_CHARS = 400'),
('first update after a silent run folds',R,'startRun(alone ? source : null)','startRun(source)'),
('the running turn counts',R,'if (idle || run.ended) endRun()','endRun()'),
("the person's message ends nothing",R,"        earlier = []\n        waiting = []\n","        waiting = []\n"),
('a progress note counts as a reply',R,"      if (isNote(m, messages[index + 1])) return\n",""),
('a question changes nothing',R,"        run.source = null\n        earlier = []\n",""),
('changed files fold',R,"        FILE_CHANGE_RE.test(m.functionId) ||\n",""),
('files changed through the shell fold',R,"|shell::fs::(?:write|sed|rm|mv)",""),
('moved files and new workers fold',R,"(?:(?:create|update|delete)-file|move|scaffold-worker)","(?:create|update|delete)-file"),
('a notice about an observer folds',R,"if (observerNoticeHeadline(wake.content)) return null","void 0"),
('approvals fold',R,"        m.pendingApproval ||\n",""),
('what the list keeps folds',R," ||\n        keepsInSight(m)\n","\n"),
('failures and stops fold',R,"if (!quiet) run.stays = true","void quiet"),
('cut-off replies count',R,"m.stopReason === 'error' ||\n      m.stopReason === 'aborted' ||\n",""),
('a reply at the length limit counts',R,"m.stopReason === 'aborted' ||\n      m.stopReason === 'length'\n","m.stopReason === 'aborted'\n"),
('questions fold',R,"    !QUESTION_RE.test(reply.content) &&\n",""),
('pictures and files fold',R," &&\n    !holdsMore(reply)\n","\n"),
('waiting checks stay behind',R,"run.ids.push(...waiting, m.id)","run.ids.push(m.id)"),
('lost events fold',R,"if (LOST.has(m.observer?.outcome)) return","void 0"),
('an observer that ended folds',R,"  'expired',\n  'invalidated',\n",""),
('news of anything replaces',R,'startRun(alone ? source : null)',"startRun(alone && source ? 'any' : null)"),
("only the observer's id counts",R,"if (!activity || activity.functionId === 'observer') return id","if (id || !activity) return id"),
('the config does not count',R,"config.some(Boolean) ? config : words","null"),
('the order of the fields counts',R,".sort(([a], [b]) => (a < b ? -1 : 1))",""),
('a timer counts by its time',R,"if (CLOCKS.has(functionId)) {","if (false) {"),
('timers that say nothing are one',R,"words.some(Boolean) ? keyOf([functionId, words]) : id","keyOf([functionId, words])"),
('reports of sub-agents fold',R,"if (functionId === 'harness::child-report') return null","void 0"),
('conditions do not count',R,"[args, filters, conditions].map","[args, filters].map"),
('a wake that said nothing has a line',R,"if (count > 0) {","if (hidden.length > 0) {"),
('the key moves with the first row',R,"names.find((name) => keys.has(name)) ?? names[0]","names[0]"),
('a row somebody reads folds',R,"(ids.some((id) => behind.has(id)) || !isInUse(row.key))","true"),
('a row under the open line comes out again',R,"(ids.some((id) => behind.has(id)) || !isInUse(row.key))","!isInUse(row.key)"),
('every word reads the chat',R,"if (!known) superseded","superseded"),
('every word makes new folds',R,"previous.find((one) => sameFold(one, fold)) ?? fold","fold"),
('the way to an update has a line behind the line',F,"if ([...hidden].every((id) => (behind.get(id) ?? 0) > others)) continue","void others"),
('one more update brings the others back',H,"shownRef.current.rows\n        .flatMap(rowEntryIds)\n        .filter((id) => hidden.has(id))","[...hidden]"),
('one more update is gone at once',H,"else leave(fold)","else void leave"),
('an open line that joins another one closes',H,"        setOpen(fold.key, true)\n      else","        leave(fold)\n      else"),
('a landing opens only the first fold',H,"if (fold.hidden.has(entryId)) setOpen(fold.key, true)","if (fold === folds[0] && fold.hidden.has(entryId) && !isOpen(fold.key)) setOpen(fold.key, true)"),
('always on',L,"useFoldUpdates() && foldsTurns","(useFoldUpdates() || true) && foldsTurns"),
('a row somebody clicked in folds',L,"(tailState === 'paused' || isInUse([key]))","tailState === 'paused'"),
('somebody who scrolled up loses rows',L,"(tailState === 'paused' || isInUse([key]))","tailState !== 'paused' && isInUse([key])"),
('the list hands over no registrations',L,"            registrations,\n            isInUse: isRowInUse,\n","            registrations: new Map(),\n            isInUse: isRowInUse,\n"),
]
tests=['update-folds.test.ts','MessageList.update-folds.test.tsx']
def clean():
    for f in glob.glob(C+'zz*'): os.remove(f)
try:
    for n,(name,f,a,b) in enumerate([('no change',R,'','')]+M):
        p=f'zz{n:02d}-'
        for x in [R,F,H,L]+tests:
            s=open(C+x).read()
            if x==f and a:
                assert s.count(a)==1,(name,s.count(a)); s=s.replace(a,b)
            for m in ['update-folds','turn-folds','use-folds','MessageList']:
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
