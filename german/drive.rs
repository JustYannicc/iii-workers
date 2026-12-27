#[allow(dead_code)]
mod after;
#[allow(dead_code)]
mod before;

fn main() {
    let (mut b, mut a, mut n) = (0, 0, 0);
    for line in include_str!("replies.tsv").lines() {
        let (raw, reply) = line.split_once('\t').unwrap();
        let reply = reply.replace("\\n", "\n");
        let was = before::accept(raw, &reply, &[]).is_some();
        let is = after::accept(raw, &reply, &[]).is_some();
        n += 1;
        b += u32::from(was);
        a += u32::from(is);
        println!("{was:5} {is:5} | {raw} | {reply:?}");
    }
    println!("accepted before {b}, after {a}, of {n}");
}
