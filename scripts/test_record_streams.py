"""What scripts/record-streams.py writes, and what it refuses to write."""
import base64
import copy
import hashlib
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("record_streams", Path(__file__).with_name("record-streams.py"))
record = importlib.util.module_from_spec(spec)
spec.loader.exec_module(record)

SSE = (
    'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":14,"output_tokens":1}}}\n\n'
    'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":9}}\n\n'
    'event: message_stop\ndata: {"type":"message_stop"}\n\n'
).encode()

ANSWER = {
    "outcome": "recorded",
    "model": "claude-haiku-5-5",
    "provider": "anthropic",
    "api_model": "claude-haiku-5-5",
    "recorded_at": "2026-12-09T10:00:00.000Z",
    "request": {"method": "POST", "path": "/v1/messages", "body": {"model": "claude-haiku-5-5", "max_tokens": 32}},
    "client_exit": 0,
    "recording": {"path": "/v1/messages", "status": 200, "content_type": "text/event-stream; charset=utf-8", "bytes": len(SSE), "truncated": False, "complete": True, "body_base64": base64.b64encode(SSE).decode()},
    "metered": {"input": 14, "output": 9, "cache_read": 0, "cache_write_5m": 0, "cache_write_1h": 0, "thinking": 0},
    "cost_usd": "0.000059",
}


def changed(**recording):
    a = copy.deepcopy(ANSWER)
    a["recording"].update(recording)
    return a


class Write(unittest.TestCase):
    def test_writes_the_bytes_as_they_came_and_a_meta_file(self):
        with tempfile.TemporaryDirectory() as d:
            sse, meta_file = record.write(ANSWER, Path(d))
            self.assertEqual(sse.name, "anthropic-claude-haiku-5-5.sse")
            self.assertEqual(sse.read_bytes(), SSE)
            meta = json.loads(meta_file.read_text())
            self.assertEqual(meta["body_file"], sse.name)
            self.assertEqual(meta["sha256"], hashlib.sha256(SSE).hexdigest())
            self.assertEqual(meta["response"], {"status": 200, "headers": {"content-type": "text/event-stream; charset=utf-8"}})
            self.assertEqual(meta["metered_by_proxy"], {"input": 14, "output": 9, "cache_read": 0, "cache_write_5m": 0, "cache_write_1h": 0})
            self.assertTrue(meta["recorded"])
            self.assertEqual(meta["request"]["time_utc"], "2026-12-09T10:00:00.000Z")

    def test_a_slash_in_the_model_does_not_leave_the_directory(self):
        a = copy.deepcopy(ANSWER)
        a["model"] = "../hy4-flash"
        with tempfile.TemporaryDirectory() as d, self.assertRaises(record.Refused):
            record.write(a, Path(d))


class Refuse(unittest.TestCase):
    def assert_refused(self, answer):
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaises(record.Refused):
                record.write(answer, Path(d))
            self.assertEqual(list(Path(d).iterdir()), [])

    def test_an_answer_that_is_not_a_recording(self):
        self.assert_refused({"outcome": "budget_month"})
        self.assert_refused({**ANSWER, "recording": None})

    def test_a_status_other_than_200(self):
        self.assert_refused(changed(status=529))

    def test_a_body_that_is_not_a_stream(self):
        self.assert_refused(changed(content_type="application/json"))

    def test_a_cut_or_unfinished_recording(self):
        self.assert_refused(changed(truncated=True))
        self.assert_refused(changed(complete=False))

    def test_bytes_of_another_length(self):
        self.assert_refused(changed(bytes=len(SSE) + 1))

    def test_a_stream_without_its_end(self):
        body = SSE.replace(b"message_stop", b"message_delta")
        self.assert_refused(changed(body_base64=base64.b64encode(body).decode(), bytes=len(body)))

    def test_anything_shaped_like_a_key(self):
        for leak in (b"sk-ant-api03-abc", b"fw_ABCDEFGH12345", b"Bearer abcdefghijklmnopqrstuvwxyz"):
            body = SSE + b"data: " + leak + b"\n\n"
            self.assert_refused(changed(body_base64=base64.b64encode(body).decode(), bytes=len(body)))


if __name__ == "__main__":
    unittest.main()
