"""Only for this try: the test console stays up for 20 minutes, and its made-up model answers every message.
"please fail" makes the turn fail, "please slow" takes eight seconds."""
import sys
root = sys.argv[1] + '/harness/tests/integration/src/'
def change(name, *pairs):
    text = open(root + name).read()
    for old, new in pairs:
        assert text.count(old) == 1, (name, old[:60], text.count(old))
        text = text.replace(old, new)
    open(root + name, 'w').write(text)
change('scenarios/streamed_text.rs', ('.scenario_timeout_ms(60_000)', '.scenario_timeout_ms(1_200_000)'))
change('scripted_router.rs', (
"""    let matched_input = without_advisory_tail_messages(&input);
""", """    let matched_input = without_advisory_tail_messages(&input);
    let asked = matched_input["messages"]
        .as_array()
        .and_then(|messages| messages.iter().rev().find(|m| m["role"] == "user"))
        .map(Value::to_string)
        .unwrap_or_default();
    if asked.contains("please slow") {
        tokio::time::sleep(std::time::Duration::from_secs(8)).await;
    }
"""), (
"""            RouterDispatchV1::Ordinal => {
                if state.next < state.script.generations.len() {
                    vec![state.next]
""", """            RouterDispatchV1::Ordinal => {
                if !asked.contains("please fail") {
                    vec![state.next.min(state.script.generations.len() - 1)]
"""), (
"""            if field_results.iter().all(|result| result.passed) {
                selected""", """            if !asked.is_empty() || field_results.iter().all(|result| result.passed) {
                selected"""))
