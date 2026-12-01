"""Community board: students share vacancies from their tracker, others copy them into theirs."""
from datetime import date, datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

import auth
import models
import schemas
from database import get_db
from job_urls import job_url_key
from routers.applications import _get_owned, _like

router = APIRouter(prefix="/api/board", tags=["board"])

REPORT_LIMIT = 3  # distinct reports that hide a post
DAILY_SHARE_LIMIT = 10  # posts per student per 24 hours


def _count(model, post=models.BoardPost):
    return select(func.count(model.id)).where(model.post_id == post.id).correlate(post).scalar_subquery()


def _visible_post(db: Session, post_id: int) -> models.BoardPost:
    P = models.BoardPost
    post = db.query(P).filter(P.id == post_id, _count(models.BoardReport) < REPORT_LIMIT).first()
    if not post:
        raise HTTPException(status_code=404, detail="Post not found")
    return post


def _tracked_keys(db: Session, user: models.User) -> set[str]:
    rows = db.query(models.Application.job_url).filter(
        models.Application.user_id == user.id, models.Application.job_url.isnot(None)
    )
    return {job_url_key(url) for (url,) in rows}


def _out(post: models.BoardPost, saves: int, user: models.User, tracked: set[str], reported: set[int]) -> dict:
    return {
        "id": post.id, "company": post.company, "position": post.position, "location": post.location,
        "source": post.source, "job_url": post.job_url, "deadline": post.deadline, "comment": post.comment,
        "created_at": post.created_at, "saves": saves,
        "saved": post.job_key in tracked, "mine": post.user_id == user.id, "reported": post.id in reported,
    }


def _present(db: Session, user: models.User, post: models.BoardPost) -> dict:
    saves = db.query(func.count(models.BoardSave.id)).filter_by(post_id=post.id).scalar()
    reported = {post.id} if db.query(models.BoardReport).filter_by(post_id=post.id, user_id=user.id).first() else set()
    return _out(post, saves, user, _tracked_keys(db, user), reported)


@router.get("", response_model=list[schemas.BoardPostOut])
def list_posts(
    search: Optional[str] = None,
    location: Optional[str] = None,
    limit: int = Query(30, ge=1, le=100),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    P = models.BoardPost
    q = db.query(P, _count(models.BoardSave).label("saves")).filter(_count(models.BoardReport) < REPORT_LIMIT)
    if search and search.strip():
        term = _like(search.strip())
        q = q.filter(or_(P.company.ilike(term, escape="\\"), P.position.ilike(term, escape="\\")))
    if location and location.strip():
        q = q.filter(P.location.ilike(_like(location.strip()), escape="\\"))
    rows = q.order_by(P.created_at.desc(), P.id.desc()).limit(limit).offset(offset).all()

    tracked = _tracked_keys(db, current_user)
    reported = {
        pid for (pid,) in db.query(models.BoardReport.post_id).filter_by(user_id=current_user.id)
    }
    return [_out(post, saves, current_user, tracked, reported) for post, saves in rows]


@router.post("", response_model=schemas.BoardPostOut, status_code=201)
def share(
    data: schemas.BoardShare,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    app = _get_owned(db, data.application_id, current_user)
    if not app.job_url:
        raise HTTPException(status_code=422, detail="Add a job link to this application before sharing it")

    P = models.BoardPost
    since = datetime.now(timezone.utc) - timedelta(hours=24)
    recent = db.query(func.count(P.id)).filter(P.user_id == current_user.id, P.created_at >= since).scalar()
    if recent >= DAILY_SHARE_LIMIT:
        raise HTTPException(status_code=429, detail="You can share up to 10 vacancies per day. Try again tomorrow")

    key = job_url_key(app.job_url)
    if db.query(P).filter(P.job_key == key).first():
        raise HTTPException(status_code=409, detail="This vacancy is already on the board")

    post = P(
        user_id=current_user.id, company=app.company, position=app.position, location=app.location,
        source=app.source, job_url=app.job_url, job_key=key, deadline=app.deadline, comment=data.comment,
    )
    db.add(post)
    try:
        db.commit()
    except IntegrityError:  # someone shared the same vacancy a moment ago
        db.rollback()
        raise HTTPException(status_code=409, detail="This vacancy is already on the board")
    db.refresh(post)
    return _present(db, current_user, post)


@router.delete("/{post_id}")
def withdraw(
    post_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    post = db.query(models.BoardPost).filter_by(id=post_id, user_id=current_user.id).first()
    if not post:
        raise HTTPException(status_code=404, detail="Post not found")
    db.delete(post)
    db.commit()
    return {"message": "Deleted", "id": post_id}


@router.post("/{post_id}/report")
def report(
    post_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    post = _visible_post(db, post_id)
    if post.user_id == current_user.id:
        raise HTTPException(status_code=400, detail="You cannot report your own post. Withdraw it instead")
    if not db.query(models.BoardReport).filter_by(post_id=post.id, user_id=current_user.id).first():
        db.add(models.BoardReport(post_id=post.id, user_id=current_user.id))
        db.commit()
    count = db.query(func.count(models.BoardReport.id)).filter_by(post_id=post.id).scalar()
    return {"reported": True, "hidden": count >= REPORT_LIMIT}


@router.post("/{post_id}/save", response_model=schemas.ApplicationOut, status_code=201)
def save_to_tracker(
    post_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    """Copies the post into the viewer's tracker as a "Saved" application."""
    post = _visible_post(db, post_id)
    if post.job_key in _tracked_keys(db, current_user):
        raise HTTPException(status_code=409, detail="Already in your tracker")

    app = models.Application(
        user_id=current_user.id, company=post.company, position=post.position, location=post.location,
        source=post.source, job_url=post.job_url, deadline=post.deadline, status="Saved",
    )
    db.add(app)
    db.flush()
    db.add(models.StatusHistory(application_id=app.id, old_status=None, new_status="Saved"))
    if not db.query(models.BoardSave).filter_by(post_id=post.id, user_id=current_user.id).first():
        db.add(models.BoardSave(post_id=post.id, user_id=current_user.id))
    db.commit()
    db.refresh(app)
    return app
