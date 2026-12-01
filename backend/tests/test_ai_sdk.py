"""The real OpenAI SDK against a local server that speaks the Responses API (server-sent events).

test_cv.py fakes the client. This file does not: it checks that what ai.py sends is what the API
expects and that the real SDK turns the stream and the error bodies into what ai.py handles.
"""
import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest

import ai

RESPONSE = {
    "id": "resp_1", "object": "response", "created_at": 0, "model": "gpt-6-luna", "output": [], "parallel_tool_calls": False,
    "tool_choice": "auto", "tools": [], "status": "completed",
    "usage": {"input_tokens": 5, "output_tokens": 7, "total_tokens": 12, "input_tokens_details": {"cached_tokens": 0}, "output_tokens_details": {"reasoning_tokens": 0}},
}


def sse(events):
    out = ""
    for i, event in enumerate(events):
        out += f"event: {event['type']}\ndata: {json.dumps({**event, 'sequence_number': i})}\n\n"
    return out.encode()


def deltas(*pieces):
    return [{"type": "response.output_text.delta", "item_id": "m", "output_index": 0, "content_index": 0, "delta": p, "logprobs": []} for p in pieces]


class Handler(BaseHTTPRequestHandler):
    scenario = {}
    seen = []

    def log_message(self, *args):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        Handler.seen.append({"path": self.path, "auth": self.headers.get("Authorization"), "body": body})
        status, payload, content_type = Handler.scenario["status"], Handler.scenario["payload"], Handler.scenario.get("type", "text/event-stream")
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


@pytest.fixture
def server(monkeypatch):
    httpd = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    monkeypatch.setenv("OPENAI_BASE_URL", f"http://127.0.0.1:{httpd.server_port}/v1")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-local-test")
    monkeypatch.delenv("CV_MODEL", raising=False)
    monkeypatch.delenv("CV_REASONING_EFFORT", raising=False)
    Handler.seen = []
    yield Handler
    httpd.shutdown()


def run(user_id=7):
    pieces, error = [], None
    try:
        for piece in ai.stream_text("SYSTEM RULES", "<resume>\nCV\n</resume>", user_id):
            pieces.append(piece)
    except ai.AiError as e:
        error = e
    return "".join(pieces), error


def test_the_request_is_what_the_responses_api_expects(server):
    server.scenario = {"status": 200, "payload": sse(deltas("ok") + [{"type": "response.completed", "response": RESPONSE}])}
    text, error = run()
    assert (text, error) == ("ok", None)
    (request,) = server.seen
    assert request["path"] == "/v1/responses" and request["auth"] == "Bearer sk-local-test"
    body = request["body"]
    assert body["model"] == "gpt-6-luna" and body["stream"] is True and body["store"] is False
    assert body["instructions"] == "SYSTEM RULES" and body["input"] == "<resume>\nCV\n</resume>"
    assert body["max_output_tokens"] == ai.MAX_OUTPUT_TOKENS
    assert len(body["safety_identifier"]) == 32
    assert "reasoning" not in body and "temperature" not in body


def test_the_answer_comes_out_in_order_across_many_events(server):
    server.scenario = {"status": 200, "payload": sse(deltas("Пр", "ив", "ет", ", ", "мир") + [{"type": "response.completed", "response": RESPONSE}])}
    assert run() == ("Привет, мир", None)


def test_reasoning_effort_is_sent_only_when_configured(server, monkeypatch):
    monkeypatch.setenv("CV_REASONING_EFFORT", "low")
    monkeypatch.setenv("CV_MODEL", "gpt-6.1-terra")
    server.scenario = {"status": 200, "payload": sse(deltas("x") + [{"type": "response.completed", "response": RESPONSE}])}
    run()
    assert server.seen[0]["body"]["reasoning"] == {"effort": "low"} and server.seen[0]["body"]["model"] == "gpt-6.1-terra"


def test_an_incomplete_response_is_reported_with_its_reason(server):
    for reason, keep in (("max_output_tokens", True), ("content_filter", False)):
        incomplete = {**RESPONSE, "status": "incomplete", "incomplete_details": {"reason": reason}}
        server.scenario = {"status": 200, "payload": sse(deltas("part") + [{"type": "response.incomplete", "response": incomplete}])}
        text, error = run()
        assert text == "part" and error is not None and error.keep_partial is keep, reason


def test_a_failed_response_does_not_expose_the_provider_message(server):
    failed = {**RESPONSE, "status": "failed", "error": {"code": "server_error", "message": "internal detail xyz"}}
    server.scenario = {"status": 200, "payload": sse([{"type": "response.failed", "response": failed}])}
    _, error = run()
    assert "had a problem" in str(error) and "xyz" not in str(error)


@pytest.mark.parametrize(
    "status, code, message",
    [
        (401, "invalid_api_key", "not set up correctly"),
        (429, "insufficient_quota", "credits on the server are used up"),
        (429, "rate_limit_exceeded", "busy right now"),
        (400, "invalid_request_error", "rejected the request"),
        (503, None, "had a problem"),
    ],
)
def test_real_error_bodies_are_mapped(server, status, code, message):
    body = json.dumps({"error": {"message": "secret provider text", "type": "x", "code": code}}).encode()
    server.scenario = {"status": status, "payload": body, "type": "application/json"}
    _, error = run()
    assert error is not None and message in str(error) and "secret provider text" not in str(error)
