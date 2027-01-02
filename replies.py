"""One assistant reply, with the event order used by acp-client's fixture."""
import json
import time

TEXT = "Hello from the example gateway."
ROUTES = {
    "chat_completions": "/v1/chat/completions",
    "responses": "/v1/responses",
    "messages": "/v1/messages",
}


def encode(value):
    return json.dumps(value, separators=(",", ":"))


def events(frames):
    return "".join(f"event: {frame['type']}\ndata: {encode(frame)}\n\n" for frame in frames)


def chat(stream, uid):
    base = dict(id="chatcmpl-" + uid, model="m", created=int(time.time()))
    usage = dict(prompt_tokens=10, completion_tokens=6, total_tokens=16)
    if not stream:
        message = dict(role="assistant", content=TEXT)
        choice = dict(index=0, message=message, finish_reason="stop")
        return encode(dict(base, object="chat.completion", choices=[choice], usage=usage))

    def frame(choices, tokens=None):
        data = dict(base, object="chat.completion.chunk", choices=choices, usage=tokens)
        return "data: " + encode(data) + "\n\n"

    return (
        frame([dict(index=0, delta=dict(role="assistant", content=""), finish_reason=None)])
        + frame([dict(index=0, delta=dict(content=TEXT), finish_reason=None)])
        + frame([dict(index=0, delta={}, finish_reason="stop")])
        + frame([], usage)
        + "data: [DONE]\n\n"
    )


def responses(stream, uid):
    part = dict(type="output_text", text=TEXT, annotations=[], logprobs=[])
    item = dict(type="message", role="assistant", id="msg_" + uid, status="completed", content=[part])
    usage = dict(input_tokens=10, output_tokens=6, total_tokens=16,
                 input_tokens_details=dict(cached_tokens=0), output_tokens_details=dict(reasoning_tokens=0))
    done = dict(object="response", created_at=int(time.time()), id="resp_" + uid, model="m",
                output=[item], status="completed", usage=usage, error=None, incomplete_details=None)
    if not stream:
        return encode(done)
    started = dict(done, output=[], status="in_progress", usage=None)
    pos = dict(item_id=item["id"], output_index=0, content_index=0)
    frames = [
        dict(type="response.created", response=started),
        dict(type="response.in_progress", response=started),
        dict(type="response.output_item.added", output_index=0, item=dict(item, content=[], status="in_progress")),
        dict(pos, type="response.content_part.added", part=dict(part, text="")),
        dict(pos, type="response.output_text.delta", delta=TEXT, logprobs=[]),
        dict(pos, type="response.output_text.done", text=TEXT, logprobs=[]),
        dict(pos, type="response.content_part.done", part=part),
        dict(type="response.output_item.done", output_index=0, item=item),
        dict(type="response.completed", response=done),
    ]
    return events([dict(frame, sequence_number=i) for i, frame in enumerate(frames)])


def messages(stream, uid):
    start = dict(type="message", role="assistant", id="msg_" + uid, model="m",
                 content=[], stop_reason=None, stop_sequence=None,
                 usage=dict(input_tokens=10, output_tokens=0, cache_read_input_tokens=0,
                            cache_creation_input_tokens=0))
    if not stream:
        return encode(dict(start, content=[dict(type="text", text=TEXT)], stop_reason="end_turn",
                           usage=dict(start["usage"], output_tokens=6)))
    return events([
        dict(type="message_start", message=start),
        dict(type="content_block_start", index=0, content_block=dict(type="text", text="")),
        dict(type="content_block_delta", index=0, delta=dict(type="text_delta", text=TEXT)),
        dict(type="content_block_stop", index=0),
        dict(type="message_delta", delta=dict(stop_reason="end_turn", stop_sequence=None),
             usage=dict(output_tokens=6)),
        dict(type="message_stop"),
    ])


def reply(api, stream, number):
    build = {"chat_completions": chat, "responses": responses, "messages": messages}[api]
    return build(stream, str(number)).encode()
