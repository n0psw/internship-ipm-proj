"""CV Lab: a recruiter's view on a student's CV in four steps, plus cover letters (see cv_prompts.py).

Stateless: the text is sent to OpenAI to build the answer and is not stored, only a counter row per
call to enforce the daily limit. The one exception is the optional saved CV (routers/profile.py),
which the student saves on purpose. The answer streams as newline-delimited JSON:
  {"t":"text","d":"..."}  a piece of the answer
  {"t":"done"}            finished
  {"t":"error","d":"...","keep":true|false}  failed; keep says whether the text so far is still useful
Problems that are known before the call (not logged in, not set up, bad input, limit reached)
are ordinary HTTP errors.
"""
import json
import logging
import os
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from sqlalchemy import func
from sqlalchemy.orm import Session

import ai
import auth
import cv_prompts
import models
import schemas
from database import get_db

router = APIRouter(prefix="/api/cv", tags=["cv"])
log = logging.getLogger("cv")

MIN_VACANCY_CHARS = 50


def daily_limit() -> int:
    try:
        return max(1, int(os.getenv("AI_DAILY_LIMIT", "20")))
    except ValueError:
        return 20


def _used_today(db: Session, user: models.User) -> int:
    since = datetime.now(timezone.utc) - timedelta(hours=24)
    U = models.AiUsage
    return db.query(func.count(U.id)).filter(U.user_id == user.id, U.created_at >= since).scalar()


def _frame(obj: dict) -> bytes:
    return (json.dumps(obj, ensure_ascii=False) + "\n").encode()


def _start(db: Session, user: models.User, kind: str, system: str, user_message: str) -> StreamingResponse:
    """Counts the call against the daily limit and streams the answer."""
    limit = daily_limit()
    used = _used_today(db, user)
    if used >= limit:
        raise HTTPException(status_code=429, detail=f"Daily limit reached ({limit} requests). Try again tomorrow.")
    db.add(models.AiUsage(user_id=user.id, kind=kind))
    db.commit()
    user_id = user.id

    def frames():
        try:
            for piece in ai.stream_text(system, user_message, user_id):
                yield _frame({"t": "text", "d": piece})
            yield _frame({"t": "done"})
        except ai.AiError as e:
            yield _frame({"t": "error", "d": str(e), "keep": e.keep_partial})
        except Exception:  # never leak internals, never log the CV
            log.exception("CV Lab call %s failed", kind)
            yield _frame({"t": "error", "d": "Something went wrong. Try again.", "keep": False})

    return StreamingResponse(
        frames(),
        media_type="application/x-ndjson",
        headers={"X-Remaining-Requests": str(max(0, limit - used - 1)), "Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


def _require_ai() -> None:
    if not ai.is_configured():
        raise HTTPException(status_code=503, detail="The AI service is not set up on this server (OPENAI_API_KEY is missing).")


@router.get("/status", response_model=schemas.CvStatus)
def status(db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    limit = daily_limit()
    return {"enabled": ai.is_configured(), "daily_limit": limit, "remaining": max(0, limit - _used_today(db, current_user))}


# Declared before "/{step}" so that "letter" is not read as a step.
@router.post("/letter")
def write_letter(
    data: schemas.LetterRequest,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    """A cover letter for one vacancy, from the CV in the request or else the saved CV."""
    _require_ai()
    cv_text = data.cv_text
    if not cv_text:
        saved = db.query(models.UserProfile).filter_by(user_id=current_user.id).first()
        if not saved:
            raise HTTPException(status_code=409, detail="Save your CV first: in CV Lab press \"Save as my CV\".")
        cv_text = saved.cv_text
    system, user_message = cv_prompts.build_letter(cv_text, data.vacancy_text, data.company, data.position)
    return _start(db, current_user, "letter", system, user_message)


@router.post("/{step}")
def run_step(
    step: cv_prompts.Step,
    data: schemas.CvRequest,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    _require_ai()
    if step == "tailor" and len(data.vacancy_text or "") < MIN_VACANCY_CHARS:
        raise HTTPException(status_code=422, detail="Paste the vacancy text (at least a few lines) to tailor the CV to it.")
    system, user_message = cv_prompts.build(step, data.cv_text, data.vacancy_text, data.mode)
    return _start(db, current_user, step, system, user_message)
