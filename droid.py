"""A single custom model for Droid Exec, with no Factory account."""
import json
import os


def launch(root, env, url):
    env['FACTORY_HOME'] = str(root / '.factory')
    settings = root / 'settings.json'
    settings.write_text(json.dumps({
        'telemetry': {'enabled': False}, 'cloudSessionSync': False,
        'customModels': [{'id': 'custom:trial', 'model': 'm', 'displayName': 'Trial',
                          'provider': 'generic-chat-completion-api', 'baseUrl': url,
                          'apiKey': '${III_GATEWAY_WORD}', 'maxContextLimit': 120000, 'maxOutputTokens': 8000}]
    }))
    return ['exec', '--output-format', os.environ.get('DROID_FORMAT','acp-daemon'),
            '--settings', str(settings), '--model', 'custom:trial']
