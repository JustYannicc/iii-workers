# The old test, told to count and not to judge: it prints how many new frames the first tab had in its second.
import sys
p = sys.argv[1]; s = open(p).read()
i = s.index("async fn live_frames_keep_flowing_across_tabs"); head, t = s[:i], s[i:]
a = "    let after = frame_seq(first_id.clone()).await;\n"
assert t.count(a) == 2, t.count(a)
one, two, three = t.split(a)
t = one + a + '    eprintln!("FRAMES alone {}", after - before);\n' + two + a + '    eprintln!("FRAMES beside {}", after - before);\n' + three
assert t.count("after >= before + 8") == 2 and t.count("pushed >= 8") == 2
t = t.replace("after >= before + 8", "after >= before").replace("pushed >= 8", "pushed < usize::MAX")
open(p, "w").write(head + t)
