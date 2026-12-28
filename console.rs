//! What our console writes, read by iii's own reader.
use iii_attachment_names::{Names, Reader, mentioned};

#[test]
fn the_marks_of_our_console_are_read() {
    let mark = |id: &str| format!("@attachment(id=\"{id}\")");
    let (a, b) = (mark("a_1"), mark("b_2"));
    for (text, ids, read) in [
        (format!("make {b} look like {a}"), vec!["b_2", "a_1"], "make image-2.png look like image.png"),
        (format!("{a}hi {b}{a}"), vec!["a_1", "b_2", "a_1"], "\"image.png\"hi \"image-2.png\"\"image.png\""),
        (format!("Now {a} and"), vec!["a_1"], "Now image.png and"),
        (format!("snake_ {a}case"), vec!["a_1"], "snake_ \"image.png\"case"),
        (format!("これ {a}を"), vec!["a_1"], "これ \"image.png\"を"),
        (format!("see ({a}), ok"), vec!["a_1"], "see (image.png), ok"),
        (format!("run `a b` {b}now"), vec!["b_2"], "run `a b` \"image-2.png\"now"),
        (format!("/review {b} this"), vec!["b_2"], "/review image-2.png this"),
        (format!("/review this {b}"), vec!["b_2"], "/review this image-2.png"),
        (format!("not `{a}`"), vec![], "not `@attachment(id=\"a_1\")`"),
    ] {
        assert_eq!(mentioned(&text).collect::<Vec<_>>(), ids, "{text}");
        for reader in [Reader::Model, Reader::Agent] {
            let mut names = Names::new(reader);
            names.add(Some("a_1"), "image.png");
            names.add(Some("b_2"), "image-2.png");
            assert_eq!(names.in_text(&text), read);
        }
    }
}
