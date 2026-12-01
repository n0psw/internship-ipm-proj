"""The one place that talks to the AI service (OpenAI, Responses API). The CV Lab calls stream_text() only.

Configuration (environment):
  OPENAI_API_KEY         required; without it the CV Lab says "not set up" instead of failing
  CV_MODEL               default gpt-6-luna, the cheapest ($0.10 / $0.50 per 1M tokens, about 0.2 cents a request).
                         If the quality is not enough: gpt-6.1-terra ($1 / $5, good at natural writing)
                         or gpt-6.2-sol ($2 / $10).
  CV_REASONING_EFFORT    optional (minimal | low | medium | high); unset uses the model's default.
                         Only reasoning models accept it, so it is not sent unless you set it.

What is sent and kept: the text of the request goes to OpenAI with store=false (OpenAI does not keep
the response for later retrieval). A hashed user id is sent as safety_identifier, never the name or
email. Nothing the user wrote is logged here, only token counts.
"""
import hashlib
import logging
import os
from collections.abc import Iterator

import openai

log = logging.getLogger("ai")

DEFAULT_MODEL = "gpt-6-luna"
MAX_OUTPUT_TOKENS = 10_000  # reasoning + answer; a full rewritten CV is ~2k tokens
TIMEOUT_SECONDS = 120.0


class AiError(Exception):
    """A problem worth showing to the user as it is written. keep_partial: the text streamed so far is still useful."""

    def __init__(self, message: str, keep_partial: bool = False):
        super().__init__(message)
        self.keep_partial = keep_partial


def is_configured() -> bool:
    return bool(os.getenv("OPENAI_API_KEY"))


def _make_client() -> openai.OpenAI:
    return openai.OpenAI(timeout=TIMEOUT_SECONDS, max_retries=1)  # reads OPENAI_API_KEY from the environment


def _safety_id(user_id: int) -> str:
    return hashlib.sha256(f"internship-tracker:{user_id}".encode()).hexdigest()[:32]


def stream_text(system: str, user: str, user_id: int | None = None) -> Iterator[str]:
    """Yields the answer piece by piece. Raises AiError with a message that is safe to show."""
    params: dict = dict(
        model=os.getenv("CV_MODEL") or DEFAULT_MODEL,
        instructions=system,
        input=user,
        max_output_tokens=MAX_OUTPUT_TOKENS,
        store=False,
        stream=True,
    )
    if effort := os.getenv("CV_REASONING_EFFORT"):
        params["reasoning"] = {"effort": effort}
    if user_id is not None:
        params["safety_identifier"] = _safety_id(user_id)

    refused = False
    incomplete = None
    try:
        with _make_client().responses.create(**params) as stream:
            for event in stream:
                kind = event.type
                if kind == "response.output_text.delta":
                    yield event.delta
                elif kind == "response.refusal.delta":
                    refused = True
                elif kind == "response.incomplete":
                    incomplete = event.response.incomplete_details.reason if event.response.incomplete_details else "unknown"
                elif kind == "response.completed":
                    usage = event.response.usage
                    log.info("openai model=%s in=%s out=%s", event.response.model, getattr(usage, "input_tokens", None), getattr(usage, "output_tokens", None))
                elif kind == "response.failed":
                    err = event.response.error
                    log.error("openai response failed: %s", getattr(err, "code", None))
                    raise AiError("The AI service had a problem. Try again.")
                elif kind == "error":
                    log.error("openai stream error: %s", getattr(event, "code", None))
                    raise AiError("The AI service had a problem. Try again.")
    except (openai.AuthenticationError, openai.PermissionDeniedError) as e:
        log.error("OpenAI rejected the API key or the account (%s, code=%s)", e.status_code, e.code)  # not e.message: it quotes part of the key
        raise AiError("The AI service is not set up correctly on the server.") from e
    except openai.RateLimitError as e:
        if e.code == "insufficient_quota":
            log.error("OpenAI quota is used up")
            raise AiError("The AI credits on the server are used up. Tell the site owner.") from e
        raise AiError("The AI service is busy right now. Try again in a minute.") from e
    except openai.APIConnectionError as e:  # includes timeouts
        raise AiError("Could not reach the AI service. Try again.") from e
    except openai.BadRequestError as e:
        log.error("OpenAI rejected the request (code=%s, param=%s)", e.code, e.param)  # not e.message: it may quote the input
        raise AiError("The AI service rejected the request.") from e
    except openai.APIStatusError as e:
        log.error("OpenAI returned %s", e.status_code)
        raise AiError("The AI service had a problem. Try again.") from e

    if refused or incomplete in ("content_filter", "steered"):
        raise AiError("The AI declined to work with this text. Remove anything unusual from it and try again.")
    if incomplete:  # max_output_tokens and anything else that stopped it early
        raise AiError("The answer was cut off. Try a shorter text.", keep_partial=True)
