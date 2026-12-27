# Breaks one guard at a time and says which tests notice; exits 1 if one goes unnoticed.
# python3 arrange-break.py <checkout>, after a full `cargo test` in ade (each try has 10 minutes).
import subprocess,sys,re
R=(sys.argv[1] if len(sys.argv)>1 else '/home/yannic/.t3/worktrees/iii-hq-workers/n18-arrange').rstrip('/')+'/ade/'
bad=0
C='src/functions/chat_rows.rs';S='src/functions/showing.rs';T='src/functions/themes.rs';M='src/functions/mod.rs'
def cut(f,a,b=''): return (f,a,b)
L=[
('unknown field in an item',C,'        no_others(&one.others, "`item`, `line`, `before` and `at` in `items`")?;\n',''),
('too many items',C,'if moves.len() > MOST_ITEMS','if moves.len() > 999'),
('an item twice',C,'one.item != Item::Spacer && !seen.insert(one.item)','one.item == Item::Spacer && !seen.insert(one.item) && false'),
('nothing asked',C,'if items.is_empty() && !reset','if false && items.is_empty() && !reset'),
('title hidden',C,'(Item::Title, Line::Hidden) =>','(Item::Title, Line::Hidden) if false =>'),
('spacer hidden',C,'(Item::Spacer, Line::Hidden) =>','(Item::Spacer, Line::Hidden) if false =>'),
('before and at',C,'if before.is_some() && input.at.is_some()','if false && before.is_some() && input.at.is_some()'),
('names there are',C,'quoted(all)','""'),
('unknown field on top',C,'"`items`, `same_height`, `title_wraps`, `reset` and `session_id`",\n    )?;','"`items`, `same_height`, `title_wraps`, `reset` and `session_id`",\n    ).ok();'),
('rows count',C,'        showing.count();\n',''),
('unshown rows cost nothing',C,'    if seen.is_some() {\n        showing.count','    if true {\n        showing.count'),
('shown looks count',T,'if changes || seen.is_some() {','if changes {'),
('saved looks count',T,'if changes || seen.is_some() {','if seen.is_some() {'),
('unshown looks cost nothing',T,'if changes || seen.is_some() {','if true {'),
('a look pushes rows out',S,'!(is_look(&change) && is_look(&one.change))','!is_look(&change)'),
('rows push a look out',S,'!(is_look(&change) && is_look(&one.change))','!is_look(&one.change)'),
('rows push rows out',S,'!(is_look(&change) && is_look(&one.change))','is_look(&change) != is_look(&one.change)'),
('a look stays beside the next',S,'one.is_in_time() && !(is_look(&change) && is_look(&one.change))','one.is_in_time()'),
('the agent hears the last window',S,'if one.seen.is_none() {\n            one.seen','if true {\n            one.seen'),
('too late is taken',S,'seen.answers(&one.change.what) && one.is_in_time()','seen.answers(&one.change.what)'),
('too late is read',S,'.filter(|one| one.is_in_time())','.filter(|_| true)'),
('limit for rows',C,'showing.turn().await.map_err(Refused::TooMany)?;','showing.turn().await.ok();'),
('limit for looks',T,'showing.turn().await.map_err(Refused::TooMany)?;','showing.turn().await.ok();'),
('a turn without an end',S,'timeout(TURN_WITHIN,','timeout(TURN_WITHIN * 99,'),
('long arrangement',C,'one.items.len() <= MOST_ITEMS','one.items.len() <= 999'),
('undo without a change',C,'    if seen.changed {\n        // A change can also','    if true {\n        // A change can also'),
('already so',C,'let mut note = if seen.changed {','let mut note = if true {'),
('compact',C,'    if seen.compact {','    if false && seen.compact {'),
('no chat named',C,'let note = if named {','let note = if true || named {'),
('one takes the other\'s',S,'''        matches!(
            (self, what),
            (Self::Look(_), What::Look(_)) | (Self::Rows(_), What::Rows(_))
        )''','        let _ = what;\n        true'),
('themes read gives rows',T,'''        let What::Look(theme_id) = change.what else {
            return None;
        };''','''    let theme_id = match change.what { What::Look(id) => id, _ => String::new() };'''),
('rows read gives looks',C,'''        let What::Rows(rows) = change.what else {
            return None;
        };''','''    let rows = match change.what { What::Rows(rows) => rows, _ => Rearrange { items: vec![], same_height: None, title_wraps: None, reset: false } };'''),
('two limits (integration)',M,'chat_rows::register(iii, showing);','drop(showing); chat_rows::register(iii, Arc::new(showing::Showing::new()));'),
]
for name,f,a,b in L:
    s=open(R+f).read()
    if s.count(a)!=1: print('NOT APPLIED',name,s.count(a)); bad+=1; continue
    cmd=['cargo','test','--locked','--all-features']+(['--test','integration'] if 'integration' in name else ['--lib','functions::'])
    try:
        open(R+f,'w').write(s.replace(a,b))
        try: o=subprocess.run(cmd,cwd=R,capture_output=True,text=True,timeout=600); out=o.stdout+o.stderr
        except subprocess.TimeoutExpired: print('HUNG',name,flush=True); bad+=1; continue
    finally: open(R+f,'w').write(s)
    failed=sorted(set(re.findall(r'^test (\S+) \.\.\. FAILED',out,re.M)))
    built='test result' in out
    bad+=not failed
    print('noticed' if failed else ('NOT NOTICED' if built else 'DID NOT BUILD'),'|',name,'|',', '.join(x.split('::')[-1] for x in failed),flush=True)
    if not built: print(out[-1500:])
sys.exit(1 if bad else 0)
