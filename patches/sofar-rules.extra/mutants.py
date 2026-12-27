import glob, os, re, subprocess, sys
D=os.getcwd()
C=D+'/src/components/chat/'
R,H,L,U='turn-folds.ts','use-folds.ts','MessageList.tsx','FoldLine.tsx'
E,O='earlier-answer.ts','use-older-pages.ts'
M=[
('a running turn folds',R,"(idle || facts.messages.slice(facts.end).some(isCommand))","true"),
('`/compact` opens the turn above it',R,"(idle || facts.messages.slice(facts.end).some(isCommand))","idle"),
('`/compact` splits a turn',R,"row.message.validation || row.message.command ? null","row.message.validation ? null"),
('the last turn needs no closing words',R,"          facts.closed &&\n","          facts.answer !== null &&\n"),
('words that a call follows close a turn',R,"(answer?.stopReason === 'end' || answer?.stopReason === 'length')","true"),
('the last stopped turn folds',R,"? !facts.stopped &&\n          facts.closed &&\n","? (facts.stopped || facts.closed) &&\n"),
('a turn folds while its answer is written',R,"((m.role === 'assistant' || m.role === 'thought') && m.streaming)","false"),
('a failed turn folds',R,"(m.role === 'system' && m.kind === 'turn-failure') ||","false ||"),
('a reply that was sent back is an answer',R,"  (message.role === 'user' && message.validation === true)\n\n","  false\n\n"),
('what comes after the answer folds',R,"if (index >= end || kept.has(message)) return false","if (message === answer || kept.has(message)) return false"),
('a stopped turn says Worked',R,"stopped ? 'Stopped' : 'Worked'","'Worked'"),
('questions fold',R,"      !QUESTION_IDS.has(message.functionId) &&\n",""),
('approvals fold',R,"      !message.pendingApproval &&\n",""),
('running calls fold',R,"      !message.running &&\n",""),
('what the list keeps folds',R,"      !keepsInSight(message)\n","      true\n"),
('pictures of the agent fold',R,"pictures?.length || IMAGE_RE","IMAGE_RE"),
('pictures in the text fold',R,"if (pictures?.length || IMAGE_RE.test(content)) return true","if (pictures?.length) return true"),
('replies that ask fold',R,"  if (QUESTION_RE.test(content.trim())) return true\n",""),
('replies with a file fold',R,"if (file && !file.range) return true","void file"),
('the words before a question fold',R,"if (asks || holdsMore(message))","if (holdsMore(message))"),
('the answer before the closing words folds',R,"for (const reply of earlierAnswers(messages, end)) kept.add(reply)",""),
('a reply somebody answered folds',R,"if (read) kept.add(read)","void read"),
('a short reply somebody answered folds',R,"if (read) kept.add(read)","if (read && read.content.trim().length >= 120) kept.add(read)"),
('the first words above a message stay, not the last',R,"const read = part.rows.flatMap(messagesOf).filter(isWords).at(-1)","const read = part.rows.flatMap(messagesOf).filter(isWords)[0]"),
('every compaction stays',R,"return message !== lastCompaction","return false"),
('a compaction alone makes a line',R,"filter((message) => !isCompaction(message)).length","length"),
('a nudge stays',R,"return message.validation === true","return false"),
('the checklist stays',R,"        message.id.endsWith(':checklist') ||\n",""),
('an event starts nothing',R,"if (item.notification) return item.notification","void 0"),
('a message into a turn is a turn of its own',R,"      turn.push(stretch)\n      continue\n","      turns.push([stretch])\n      continue\n"),
('an event in a turn splits it',R,"opener?.role === 'user' && !opener.notification","opener?.role === 'user'"),
('a turn run again counts for the first',R,"turn !== current.turn","false"),
('the key is the message',R,"first.turn ?? first.opener?.id","first.opener?.id"),
('a fold behind another one has a line',R,"if ([...hidden].every((id) => (behind.get(id) ?? 0) > others)) continue","void others"),
('nothing leaves slowly',R,"      else if (!gone.has(row.message.id)) {","      else if (false) {"),
('a batch goes with its last hidden call',R,"      output.push({ ...row, kept })\n",""),
('rows that leave stay',H,"window.setTimeout(() => setLeaving(NO_KEYS), LEAVE_MS)","0"),
('less motion changes nothing',H,"if (open || still)","if (open)"),
('nobody asks who is at the steps',H,"wasOpen || isInUse(behind.map(({ key }) => key))","wasOpen"),
('a landing opens nothing',H,"if (focusMessageId && hidden.has(focusMessageId)) reveal(focusMessageId)",""),
('a finished turn folds at once, whoever is there',H,"chosen.get(key) ?? ended.has(key)","chosen.get(key) ?? false"),
('a turn that goes on is remembered as closed',H,"return left.length === current.size ? current : new Map(left)","return left ? current : current"),
('clicks do not count',L,"usedRowsRef.current.add(key)","void key"),
('scrolled up does not count',L,"    if (tailStateRef.current === 'paused') return true\n    const focused","    const focused"),
('marked text does not count',L,"marked?.intersectsNode(row) || ",""),
('text marked anywhere counts',L,"keys.has((row as HTMLElement).dataset.messageRow ?? '') &&","keys &&"),
('the answer does not name the model',L,"messages.filter((m) => !foldedEntries.has(m.id))","messages"),
('failed calls fold',L,"(callFailed(renderers, call) ||\n","(false ||\n"),
('failed commands fold',L,"commandFailure(\n","((_: unknown) => undefined)(\n"),
('what a batch keeps shows as its last call',L,"? row.items.filter((item) => kept.has(item.message.id))","? latestItems"),
('older pages load by themselves',L,"holdOlder(holdsOlder)","void holdsOlder"),
('one flick loads page after page',O,"if (now - lastUpRef.current > FLICK_GAP_MS) setHeld(false)","setHeld(false)"),
('showcases fold',L,"foldTurns = !defaultOpenCalls","foldTurns = true"),
('every word reads every turn',R,"        before !== undefined &&\n        readWith === tells &&","        before !== undefined &&\n        false &&"),
('what stays in sight is asked only once',R,"same && askedWith === keepsInSight ? before.folds","same ? before.folds"),
('a link to a line stays',R,"if (file && !file.range) return true","if (file) return true"),
('nobody looks for the question',L,"hasOlderHistory && flatRows[0]?.kind === 'fold' ? flatRows[0].key : null","null"),
('the question of every turn is looked for',O,"line !== null && line === wanted && asked","line !== null && asked"),
('the question is looked for without end',O," && asked < MOST_PAGES_FOR_A_QUESTION",""),
('the switch does nothing',L,"foldTurns && switchedOn","foldTurns"),
('a table is a reply like another',E,"reply === table || reply === longest","reply === longest"),
('a table pushes the answer out',E,"reply === table || reply === longest","reply === (table ?? longest)"),
('the last long reply wins, and not the longest',E,"if (!longest || lengthOf(reply) >= lengthOf(longest)) longest = reply","longest = reply"),
('the first of two as long wins',E,"lengthOf(reply) >= lengthOf(longest)","lengthOf(reply) > lengthOf(longest)"),
('what the closing words say again stays',E,"longest && lengthOf(longest) < closing * CLEARLY_LONGER","false"),
('a short list is no answer',E," || listItems(text) > 1",""),
('code is no answer',E," || CODE.test(text)",""),
('any words are an answer',E,"text.length >= MIN_ANSWER","text.length >= 1"),
('progress notes are answers',E,"  !isProgressNote(text) &&\n",""),
('no answer opens with Let me',E,"  !ANSWER_OPENER.test(text)\n","  true\n"),
('the turn above a message sent now opens',R,"? !atWork || before?.over !== false\n","? !atWork\n"),
('a turn folds before the next row says whose the message is',R,"? !atWork || before?.over !== false\n","? true\n"),
('a chat written long ago never folds',R,"closed || (closing.length > 0 && answer?.stopReason === undefined)","closed"),
('only the last words are the answer',R,"const end = closing[0] ?? messages.length","const end = last ?? messages.length"),
('the last words of a stopped turn fold',R,"if (closing.length === 0 && answer) kept.add(answer)","if (!stopped && closing.length === 0 && answer) kept.add(answer)"),
('a progress note with a file stays',R,"if (isNote || isProgressNote(content.trim())) return false","if (isNote) return false"),
('a short step with a file stays',R,"if (isNote || isProgressNote(content.trim())) return false","if (isProgressNote(content.trim())) return false"),
('a link to a stored file folds',R,"if (links.some((href) => STORAGE_RE.test(href))) return true",""),
('a wake of Claude Code starts nothing',R,"if (isSentNotice(row.message)) return row.message",""),
('only a notice with a key starts a turn',R,"(?:idem_|q_|[0-9a-f]{32}$)","(?:idem_)"),
('a turn begun by a notice has no time',R,"role: 'user',\n          content: ''","role: opener.role as 'user',\n          content: ''"),
('answers on the way fold',R,"for (const reply of answersOnTheWay(withOpeners, chatTellsSteps))\n    kept.add(reply)",""),
('no chat tells its steps apart',R,"const tells = tellsSteps(rows)","const tells = false"),
('a call without words tells the steps apart',R,"      isWords(row.message) &&\n      row.message.stopReason === 'function_call'","      row.message.role === 'assistant' &&\n      row.message.stopReason === 'function_call'"),
('a turn read before is not read again when the chat tells more',R,"        readWith === tells &&\n",""),
('a step that says end is an answer',R,"sameEntry || (next.role === 'function-call' && !tellsItsEnd)","next.role === 'function-call' && !tellsItsEnd"),
('a call that comes next is the step\'s own everywhere',R,"(next.role === 'function-call' && !tellsItsEnd)","next.role === 'function-call'"),
('the steps of an imported chat are answers',R,"(next.role === 'function-call' && !tellsItsEnd)","false"),
('a reply sent back for its form stays',R,"ended && !(next.role === 'user' && next.validation)","ended"),
('the second of two that ended folds',R,"        found.add(next)\n","        void next\n"),
('the expand command finds nothing',U,'        data-message-action="toggle"\n',''),
('what is in use folds',L," || row.querySelector('[data-in-use]')",""),
('what is in use anywhere counts',L,"row.querySelector('[data-in-use]')","document.querySelector('[data-in-use]')"),
# Work that a message came into the middle of.
('cut work never folds',R,"            : answeredBelow ||\n              (before?.over === true && !before.facts.wasClosed))","            : false)"),
('cut work folds before the next answer',R,"            : answeredBelow ||\n","            : true ||\n"),
('cut work folds once the agent rests',R,"            : answeredBelow ||\n","            : idle ||\n"),
('cut work opens again when the chat is busy',R,"            : answeredBelow ||\n              (before?.over === true && !before.facts.wasClosed))","            : answeredBelow)"),
('an answer that went on folds as cut work at once',R,"(before?.over === true && !before.facts.wasClosed)","before?.over === true"),
('a failed turn below counts as an answer',R,"      if (!over || facts.stays) continue\n","      if (over && facts.wasClosed) answeredBelow = true\n      if (!over || facts.stays) continue\n"),
('a stopped turn below counts as an answer',R,"      if (facts.wasClosed) answeredBelow = true\n","      answeredBelow = true\n"),
('only the piece above the answer folds',R,"      if (facts.wasClosed) answeredBelow = true\n","      answeredBelow = facts.wasClosed\n"),
('the last note of cut work folds',R,"if (closing.length === 0 && answer) kept.add(answer)","if (stopped && closing.length === 0 && answer) kept.add(answer)"),
('cut work without a word has no line',R,"!facts.messages.some(isAgents)) continue","!facts.answer) continue"),
('a note to the model alone makes a line',R,"      if (!facts.stopped && !facts.messages.some(isAgents)) continue\n",""),
('a turn stopped before it began has no line',R,"if (!facts.stopped && !facts.messages.some(isAgents))","if (!facts.messages.some(isAgents))"),
('cut work ends at its last note',R,"stopped || !wasClosed ? messages","stopped ? messages"),
('cut work says only Worked',R,"did === 'Worked' && !wasClosed ? ' so far' : ''","''"),
('every line says so far',R,"did === 'Worked' && !wasClosed","did === 'Worked'"),
('a later part says so far too',R,"did === 'Worked' && !wasClosed","!wasClosed"),
('no "so far" without a time',R,"? did + soFar","? did"),
('no "so far" with a time',R,"${time}${soFar}`","${time}`"),
]
tests=['turn-folds.test.ts','earlier-answer.test.ts','MessageList.turn-folds.test.tsx']
def clean():
    for f in glob.glob(C+'zz*'): os.remove(f)
try:
    for n,(name,f,a,b) in enumerate([('no change',R,'','')]+M):
        p=f'zz{n:02d}-'
        for x in [R,H,L,U,E,O]+tests:
            s=open(C+x).read()
            if x==f and a:
                assert s.count(a)==1,(name,s.count(a)); s=s.replace(a,b)
            for m in ['turn-folds','use-folds','MessageList','FoldLine','earlier-answer','use-older-pages']:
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
