"""Settings for Grok Build's unified 2.x CLI."""

def launch(root, env, url):
    folder = root / '.grok'
    folder.mkdir(exist_ok=True)
    env.update(GROK_HOME=str(folder), XAI_API_KEY=env['III_GATEWAY_WORD'],
               GROK_XAI_API_BASE_URL=url, GROK_DEFAULT_MODEL='trial')
    (folder/'config.toml').write_text(f'''[cli]
auto_update = false
[models]
default = "trial"
allowed_models = ["trial"]
session_summary = "trial"
image_description = "trial"
web_search = "trial"
[model.trial]
model = "m"
env_key = "III_GATEWAY_WORD"
api_backend = "chat_completions"
base_url = "{url}"
context_window = 128000
max_completion_tokens = 8000
supports_backend_search = false
''')
    return ['agent','stdio']
