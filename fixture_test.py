"""The first request may carry tools without being the conversation."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from cards import Card
from requests_seen import PIXEL, user_image


class Fixtures(unittest.TestCase):
    def test_side_request_then_command_or_file(self):
        with TemporaryDirectory() as tmp:
            for kind, name, fields in (("command", "run_terminal_command", ["command", "is_background"]),
                                       ("file", "write", ["file_path", "content"])):
                card = Card(kind, Path(tmp))
                body = {"messages": [{"role": "user", "content": "Say hello."}],
                        "tools": [{"function": {"name": "summary"}}]}
                self.assertIsNone(card.request(body, True))
                self.assertFalse(card.called)
                params = dict(properties={key: {} for key in fields}, required=fields)
                body["tools"] = [dict(function=dict(name=name, parameters=params))]
                message = json.loads(card.request(body, False))["choices"][0]["message"]
                tool = message["tool_calls"][0]["function"]
                self.assertEqual(name, tool["name"])
                self.assertEqual(set(fields), set(json.loads(tool["arguments"])))

    def test_image_must_be_attached(self):
        url = "data:image/png;base64," + PIXEL
        image = dict(type="image_url", image_url=dict(url=url))
        self.assertEqual("original", user_image([dict(role="user", content=[image])]))
        self.assertIsNone(user_image([dict(role="user", content=[dict(type="text", text=url)])]))


if __name__ == "__main__":
    unittest.main()
