"""Make each comparison differ in one setting from the baseline."""
import json


def settings(api, url, variant):
    configured = variant in ("profile", "command", "file", "vision")
    limit = "max_retries = 0" if configured or variant == "no-retries" else ""
    deny = '[permission]\ndeny = ["WebSearch(*)", "WebFetch(*)"]' if configured else ""
    summary = variant == "label-summary"
    labels = ["trial", "summary"] if summary else ["trial"]
    effort = 'supports_reasoning_effort = true\nreasoning_effort = "high"' if variant == "effort" else "supports_reasoning_effort = false"
    config = f'''[cli]
    auto_update = false
    {deny}
    [models]
    {limit}
    default = "trial"
    allowed_models = {json.dumps(labels)}
    session_summary = "{labels[-1]}"
    image_description = "trial"
    web_search = "trial"
    [model.trial]
    model = "m"
    env_key = "III_GATEWAY_WORD"
    api_backend = "{api}"
    base_url = "{url}"
    context_window = 128000
    max_completion_tokens = 8000
    vision = {json.dumps(variant == "vision")}
    supports_backend_search = false
    {effort}
    {limit}
    '''
    if summary:
        model = config.split("[model.trial]", 1)[1]
        config += "[model.summary]" + model.replace('model = "m"', 'model = "m-summary"')
    return config
