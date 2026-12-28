#[allow(dead_code)] mod after;
#[allow(dead_code)] mod before;
// drive FILE: one "raw<TAB>reply" a line; prints: accepted before, accepted after
fn main() {
    let text = std::fs::read_to_string(std::env::args().nth(1).unwrap()).unwrap();
    for line in text.lines().filter(|l| l.contains('\t')) {
        let (raw, reply) = line.split_once('\t').unwrap();
        let (raw, reply) = (raw.replace("\\n", "\n"), reply.replace("\\n", "\n"));
        println!("{:5} {:5} | {raw:?} -> {reply:?}", before::accept(&raw, &reply, &[]).is_some(), after::accept(&raw, &reply, &[]).is_some());
    }
}
