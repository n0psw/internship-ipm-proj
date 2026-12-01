"""The student's saved CV, kept only when they press "Save as my CV" and deletable at any time.

It lets cover letters be written without pasting the CV again (also from the browser extension,
which never sees the CV text). The browser hides email, phone and @handles before saving.
"""
from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

import auth
import models
import schemas
from database import get_db

router = APIRouter(prefix="/api/profile", tags=["profile"])


def _out(profile: models.UserProfile | None) -> dict:
    if not profile:
        return {"has_cv": False, "cv_text": None, "updated_at": None}
    return {"has_cv": True, "cv_text": profile.cv_text, "updated_at": profile.updated_at}


@router.get("", response_model=schemas.ProfileOut)
def get_profile(db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    return _out(db.query(models.UserProfile).filter_by(user_id=current_user.id).first())


@router.put("/cv", response_model=schemas.ProfileOut)
def save_cv(
    data: schemas.ProfileCvIn,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    profile = db.query(models.UserProfile).filter_by(user_id=current_user.id).first()
    if profile:
        profile.cv_text = data.cv_text
    else:
        profile = models.UserProfile(user_id=current_user.id, cv_text=data.cv_text)
        db.add(profile)
    db.commit()
    db.refresh(profile)
    return _out(profile)


@router.delete("")
def delete_profile(db: Session = Depends(get_db), current_user: models.User = Depends(auth.get_current_user)):
    db.query(models.UserProfile).filter_by(user_id=current_user.id).delete()
    db.commit()
    return {"message": "Deleted"}
