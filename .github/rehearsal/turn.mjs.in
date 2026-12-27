if (existsSync("/proof/turn-at")) {
  const turnAt = Number(readFileSync("/proof/turn-at", "ascii"));
  assert.ok(Date.now() < turnAt);
  await delay(turnAt - Date.now());
  const reply = await post(
    "/v1/responses",
    { model: "gpt-5", input: "hello", stream: false },
    issued.body.key
  );
  assert.equal(reply.status, 200);
  assert.equal(reply.body.status, "completed");
}
