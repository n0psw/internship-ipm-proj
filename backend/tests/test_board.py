"""Community board: share a vacancy, copy it into your own tracker, report and withdraw."""
import pytest

import models
from database import SessionLocal
from routers.board import DAILY_SHARE_LIMIT, REPORT_LIMIT
from tests.conftest import _register

URL = "https://hh.kz/vacancy/140006843"


@pytest.fixture
def third_headers(client):
    return _register(client, "carol@example.com", name="Carol")


def share(client, headers, app, **extra):
    return client.post("/api/board", json={"application_id": app["id"], **extra}, headers=headers)


def board(client, headers, **params):
    return client.get("/api/board", params=params, headers=headers).json()


# ─── sharing ──────────────────────────────────────────────────────────────────

def test_share_copies_only_the_public_facts(client, auth_headers, make_app):
    app = make_app(
        company="KLEESOFT", position="HR Intern", job_url=URL, location="Алматы", source="hh.ru",
        deadline="2026-12-20", notes="my secret plan", contact_name="Anna", contact_info="anna@x.kz",
        cv_version="CV v3", status="Interview",
    )
    r = share(client, auth_headers, app, comment="  Good for first-years  ")
    assert r.status_code == 201
    post = r.json()
    assert (post["company"], post["position"], post["location"], post["source"]) == ("KLEESOFT", "HR Intern", "Алматы", "hh.ru")
    assert post["job_url"] == URL and post["deadline"] == "2026-12-20" and post["comment"] == "Good for first-years"
    assert post["mine"] is True and post["saves"] == 0
    # nothing private leaks, and the sharer's identity is not part of the response
    assert not {"notes", "contact_name", "contact_info", "cv_version", "status", "user_id", "email", "name"} & post.keys()


def test_blank_comment_is_stored_as_none(client, auth_headers, make_app):
    assert share(client, auth_headers, make_app(job_url=URL), comment="   ").json()["comment"] is None


def test_an_application_without_a_link_cannot_be_shared(client, auth_headers, make_app):
    r = share(client, auth_headers, make_app())
    assert r.status_code == 422 and "job link" in r.json()["detail"]


def test_cannot_share_someone_elses_application(client, auth_headers, other_headers, make_app):
    app = make_app(headers=other_headers, job_url=URL)
    assert share(client, auth_headers, app).status_code == 404


def test_the_same_vacancy_is_on_the_board_once(client, auth_headers, other_headers, make_app):
    share(client, auth_headers, make_app(job_url=URL))
    mine_again = make_app(job_url=URL + "?utm_source=tg")
    theirs = make_app(headers=other_headers, job_url="https://almaty.hh.kz/vacancy/140006843/")
    for app, headers in ((mine_again, auth_headers), (theirs, other_headers)):
        r = share(client, headers, app)
        assert r.status_code == 409 and "already on the board" in r.json()["detail"]
    assert len(board(client, auth_headers)) == 1


def test_daily_share_limit(client, auth_headers, make_app):
    for i in range(DAILY_SHARE_LIMIT):
        assert share(client, auth_headers, make_app(job_url=f"https://hh.kz/vacancy/{i + 1}")).status_code == 201
    r = share(client, auth_headers, make_app(job_url="https://hh.kz/vacancy/999"))
    assert r.status_code == 429


def test_sharing_requires_login(client):
    assert client.post("/api/board", json={"application_id": 1}).status_code == 401
    assert client.get("/api/board").status_code == 401


# ─── listing ──────────────────────────────────────────────────────────────────

def test_everyone_sees_the_post_with_their_own_flags(client, auth_headers, other_headers, make_app):
    post = share(client, auth_headers, make_app(job_url=URL, company="KLEESOFT")).json()
    seen = board(client, other_headers)
    assert [p["id"] for p in seen] == [post["id"]]
    assert seen[0]["mine"] is False and seen[0]["saved"] is False and seen[0]["reported"] is False


def test_newest_first_search_location_and_paging(client, auth_headers, make_app):
    for i, (company, location) in enumerate([("Kaspi", "Almaty"), ("Kolesa", "Almaty"), ("EPAM", "Astana")]):
        share(client, auth_headers, make_app(company=company, position="Intern", location=location, job_url=f"https://x.kz/{i}"))
    assert [p["company"] for p in board(client, auth_headers)] == ["EPAM", "Kolesa", "Kaspi"]
    assert [p["company"] for p in board(client, auth_headers, search="kas")] == ["Kaspi"]
    assert [p["company"] for p in board(client, auth_headers, location="astana")] == ["EPAM"]
    assert [p["company"] for p in board(client, auth_headers, limit=1, offset=1)] == ["Kolesa"]
    assert board(client, auth_headers, search="100%") == []  # LIKE wildcards are literal


# ─── saving into the tracker ──────────────────────────────────────────────────

def test_save_creates_a_saved_application_and_counts(client, auth_headers, other_headers, make_app):
    post = share(client, auth_headers, make_app(job_url=URL, company="KLEESOFT", position="HR Intern", location="Алматы", deadline="2026-12-20")).json()
    r = client.post(f"/api/board/{post['id']}/save", headers=other_headers)
    assert r.status_code == 201
    app = r.json()
    assert (app["company"], app["position"], app["location"], app["job_url"], app["deadline"], app["status"]) == (
        "KLEESOFT", "HR Intern", "Алматы", URL, "2026-12-20", "Saved")
    history = client.get(f"/api/applications/{app['id']}/history", headers=other_headers).json()
    assert [(h["old_status"], h["new_status"]) for h in history] == [(None, "Saved")]
    # it is in their tracker now, marked as such on the board, and counted
    assert [a["id"] for a in client.get("/api/applications", headers=other_headers).json()] == [app["id"]]
    seen = board(client, other_headers)[0]
    assert seen["saved"] is True and seen["saves"] == 1


def test_saving_twice_is_refused_and_does_not_duplicate(client, auth_headers, other_headers, make_app):
    post = share(client, auth_headers, make_app(job_url=URL)).json()
    client.post(f"/api/board/{post['id']}/save", headers=other_headers)
    r = client.post(f"/api/board/{post['id']}/save", headers=other_headers)
    assert r.status_code == 409 and r.json()["detail"] == "Already in your tracker"
    assert len(client.get("/api/applications", headers=other_headers).json()) == 1


def test_a_vacancy_already_in_my_tracker_is_marked_and_cannot_be_saved(client, auth_headers, other_headers, make_app):
    post = share(client, auth_headers, make_app(job_url=URL)).json()
    make_app(headers=other_headers, job_url="https://almaty.hh.kz/vacancy/140006843?query=intern")
    assert board(client, other_headers)[0]["saved"] is True
    assert client.post(f"/api/board/{post['id']}/save", headers=other_headers).status_code == 409


def test_saving_again_after_deleting_counts_one_save(client, auth_headers, other_headers, make_app):
    post = share(client, auth_headers, make_app(job_url=URL)).json()
    first = client.post(f"/api/board/{post['id']}/save", headers=other_headers).json()
    client.delete(f"/api/applications/{first['id']}", headers=other_headers)
    assert client.post(f"/api/board/{post['id']}/save", headers=other_headers).status_code == 201
    assert board(client, other_headers)[0]["saves"] == 1


# ─── withdraw and report ──────────────────────────────────────────────────────

def test_only_the_sharer_can_withdraw(client, auth_headers, other_headers, make_app):
    post = share(client, auth_headers, make_app(job_url=URL)).json()
    assert client.delete(f"/api/board/{post['id']}", headers=other_headers).status_code == 404
    assert client.delete(f"/api/board/{post['id']}", headers=auth_headers).status_code == 200
    assert board(client, other_headers) == []
    # the vacancy can be shared again afterwards
    assert share(client, other_headers, make_app(headers=other_headers, job_url=URL)).status_code == 201


def test_withdrawing_keeps_copies_that_others_already_saved(client, auth_headers, other_headers, make_app):
    post = share(client, auth_headers, make_app(job_url=URL)).json()
    client.post(f"/api/board/{post['id']}/save", headers=other_headers)
    assert client.delete(f"/api/board/{post['id']}", headers=auth_headers).status_code == 200
    assert len(client.get("/api/applications", headers=other_headers).json()) == 1


def test_reports_hide_a_post_after_the_limit(client, auth_headers, other_headers, third_headers, make_app):
    assert REPORT_LIMIT == 3
    post = share(client, auth_headers, make_app(job_url=URL)).json()
    extra = [_register(client, f"r{i}@example.com") for i in range(REPORT_LIMIT)]
    r = client.post(f"/api/board/{post['id']}/report", headers=other_headers)
    assert r.json() == {"reported": True, "hidden": False}
    assert board(client, other_headers)[0]["reported"] is True
    client.post(f"/api/board/{post['id']}/report", headers=other_headers)  # same person again changes nothing
    client.post(f"/api/board/{post['id']}/report", headers=third_headers)
    assert board(client, extra[0])  # two distinct reports: still visible
    assert client.post(f"/api/board/{post['id']}/report", headers=extra[0]).json()["hidden"] is True
    assert board(client, extra[1]) == [] and board(client, auth_headers) == []
    assert client.post(f"/api/board/{post['id']}/save", headers=extra[1]).status_code == 404
    assert client.post(f"/api/board/{post['id']}/report", headers=extra[1]).status_code == 404


def test_cannot_report_your_own_post(client, auth_headers, make_app):
    post = share(client, auth_headers, make_app(job_url=URL)).json()
    assert client.post(f"/api/board/{post['id']}/report", headers=auth_headers).status_code == 400


def test_unknown_post(client, auth_headers):
    assert client.post("/api/board/999/save", headers=auth_headers).status_code == 404
    assert client.post("/api/board/999/report", headers=auth_headers).status_code == 404
