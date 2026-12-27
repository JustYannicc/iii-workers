import sys
import os; R=os.getcwd()+'/src/'
def sub(p,old,new):
    s=open(R+p).read()
    assert s.count(old)==1,(p,s.count(old),old)
    open(R+p,'w').write(s.replace(old,new))
# a repeating rule is missed
sub('archive_after_turn/look.rs','            !binding.is_spent()\n','            (crate::bindings::is_active_observer(binding, 0) && !binding.is_spent())\n')
# a message between the look and the archive is not noticed
sub('archive_after_turn.rs','if deps.locks.waited_for(id) {','if false && deps.locks.waited_for(id) {')
# the wish outlives its turn
s=open(R+'turn_loop.rs').read()
i=s.index('async fn finalize_completed(')
j=s.index('record.after_turn.take()',i)
open(R+'turn_loop.rs','w').write(s[:j]+'record.after_turn.clone()'+s[j+len('record.after_turn.take()'):])
# whoever wrote last, it was the person
sub('archive_after_turn.rs','Ok(if theirs {','Ok(if theirs || true {')
sub('archive_after_turn.rs','record.written_at.is_some() && newest.origin.is_none()','true')
# a message after the call is not noticed
sub('archive_after_turn/look.rs','Ok(newest.map(|newest| &newest.entry_id) != wish.after_entry_id.as_ref())','Ok(false && newest.map(|newest| &newest.entry_id) != wish.after_entry_id.as_ref())')
# a failed last call and a draft do not count
sub('archive_after_turn/look.rs','        .unwrap_or(false)','        .unwrap_or(false) && false')
sub('archive_after_turn/look.rs','} else if chat.has_draft() {','} else if false && chat.has_draft() {')
# a gate that does not answer holds nothing
sub('archive_after_turn/look.rs','        .filter(|held| held.complete)\n        .ok_or_else(|| HarnessError::Dependency("the held calls could not be listed".into()))?;','        .unwrap_or(approvals::Pending { records: Vec::new(), complete: true });')
# how the turn ended does not matter
sub('archive_after_turn.rs','cut_short(record).or_else(|| record','cut_short(record).filter(|_| false).or_else(|| record')
# a command in the background is not looked for
sub('archive_after_turn/look.rs','    if started.is_empty() {','    if !started.is_empty() || started.is_empty() {')
# a message on its way is not seen
sub('archive_after_turn.rs','if deps.locks.is_coming(id) {','if false && deps.locks.is_coming(id) {')
# a shell that is gone counts as one that does not answer
sub('archive_after_turn/look.rs','Err(_) if super::is_absent(deps, SHELL_LIST).await','Err(_) if false && super::is_absent(deps, SHELL_LIST).await')
# an end that fails says nothing
sub('archive_after_turn.rs','&& open.is_err()','&& false && open.is_err()')
