//! TRY-001: iii's own agent starts four servers with `shell::exec_bg`, for a
//! browser test of the chat's side panel. The real harness makes the calls and
//! the real `ide` worker runs them; only the model is scripted.

use serde_json::{Value, json};

use super::ScenarioDriver;
use super::dsl::{Generation, Model, Request, Response, Scenario, Send};
use crate::fixtures::ScenarioFixture;

const START: &str = "shell::exec_bg";

fn server(script: &str, port: &str) -> Value {
    json!({ "command": "python3", "args": [format!("/tmp/try-servers/{script}"), port] })
}

pub(super) fn scenario() -> ScenarioFixture {
    const ID: &str = "TRY-001";

    Scenario::new(
        ID,
        "try-servers",
        "An agent's background commands leave servers running, for a person to see in the chat.",
        ScenarioDriver::Playground,
        Model::scripted("fixture-model"),
    )
    .send(
        Send::message("Start the till, the printer and the twins.")
            .idempotency_key("{{run_id}}:try-001")
            .allow_id(START)
            // Observed for the chat later, by the browser test.
            .allow_id("github::pr::on-event"),
    )
    .generation(
        Generation::new(1)
            .expect(
                Request::new()
                    .turn_request()
                    .system_prompt_regex(".")
                    .messages_subset([json!({ "role": "user" })])
                    .tools_subset([]),
            )
            .respond(Response::function_calls_raw(
                vec![
                    ("call-till", START, server("till.py", "5173")),
                    ("call-printer", START, server("printer.py", "5174")),
                    ("call-twin-1", START, server("twin.py", "5177")),
                    ("call-twin-2", START, server("twin.py", "5178")),
                ],
                8,
                4,
            )),
    )
    .generation(
        Generation::new(2)
            .expect(
                Request::new()
                    .turn_request()
                    .system_prompt_regex(".")
                    .messages_subset([json!({ "role": "user" })])
                    .tools_subset([]),
            )
            .respond(Response::text("All four run.", 10, 2)),
    )
    // The steps of the browser test follow the turn.
    .scenario_timeout_ms(180_000)
    .verify(|_| Ok(()))
    .build()
}
