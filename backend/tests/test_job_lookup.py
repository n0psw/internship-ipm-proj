"""Browser extension support: GET /api/applications/lookup and the job link key it relies on."""
import pytest

from job_urls import job_url_key


@pytest.mark.parametrize(
    "a, b",
    [
        ("https://hh.kz/vacancy/140006843", "https://almaty.hh.kz/vacancy/140006843?hhtmFrom=vacancy_search_list&query=intern"),
        ("https://hh.ru/vacancy/140006843", "https://hh.kz/vacancy/140006843/"),
        ("https://www.linkedin.com/jobs/view/4454002651/", "https://kz.linkedin.com/jobs/view/client-services-intern-at-visa-4454002651?trk=public_jobs"),
        ("https://www.linkedin.com/jobs/view/4454002651", "https://www.linkedin.com/jobs/search/?currentJobId=4454002651&keywords=intern"),
        ("https://kaspi.kz/careers/backend", "https://www.kaspi.kz/careers/backend/?utm_source=tg&utm_medium=post#apply"),
        ("kaspi.kz/careers/backend", "https://kaspi.kz/careers/backend"),
        ("https://jobs.example.com/p?id=7&b=2", "https://jobs.example.com/p?b=2&id=7&utm_campaign=x"),
    ],
)
def test_same_vacancy_gets_the_same_key(a, b):
    assert job_url_key(a) == job_url_key(b)


@pytest.mark.parametrize(
    "a, b",
    [
        ("https://hh.kz/vacancy/1", "https://hh.kz/vacancy/2"),
        ("https://www.linkedin.com/jobs/view/1", "https://www.linkedin.com/jobs/view/2"),
        ("https://jobs.example.com/p?id=7", "https://jobs.example.com/p?id=8"),  # the id is the page
        ("https://kaspi.kz/careers/backend", "https://kaspi.kz/careers/frontend"),
        ("https://kaspi.kz/a", "https://kolesa.kz/a"),
    ],
)
def test_different_vacancies_get_different_keys(a, b):
    assert job_url_key(a) != job_url_key(b)


def test_garbage_does_not_raise():
    assert job_url_key("http://[bad") == "http://[bad"
    assert job_url_key("") == ""


def lookup(client, headers, url):
    return client.get("/api/applications/lookup", params={"url": url}, headers=headers)


def test_lookup_finds_the_saved_vacancy_despite_tracking_params(client, auth_headers, make_app):
    saved = make_app(company="KLEESOFT", position="HR Intern", job_url="https://hh.kz/vacancy/140006843")
    r = lookup(client, auth_headers, "https://almaty.hh.kz/vacancy/140006843?hhtmFrom=vacancy_search_list")
    assert r.status_code == 200
    assert r.json()["id"] == saved["id"]
    assert r.json()["company"] == "KLEESOFT"


def test_lookup_returns_null_when_not_saved(client, auth_headers, make_app):
    make_app(job_url="https://hh.kz/vacancy/1")
    r = lookup(client, auth_headers, "https://hh.kz/vacancy/2")
    assert r.status_code == 200 and r.json() is None


def test_lookup_ignores_applications_without_a_link(client, auth_headers, make_app):
    make_app()
    assert lookup(client, auth_headers, "https://hh.kz/vacancy/1").json() is None


def test_lookup_only_sees_own_applications(client, auth_headers, other_headers, make_app):
    make_app(headers=other_headers, job_url="https://hh.kz/vacancy/1")
    assert lookup(client, auth_headers, "https://hh.kz/vacancy/1").json() is None


def test_lookup_prefers_the_newest_duplicate(client, auth_headers, make_app):
    make_app(position="first", job_url="https://hh.kz/vacancy/1")
    newer = make_app(position="second", job_url="https://hh.kz/vacancy/1?query=x")
    assert lookup(client, auth_headers, "https://hh.kz/vacancy/1").json()["id"] == newer["id"]


def test_lookup_requires_login_and_a_url(client, auth_headers):
    assert client.get("/api/applications/lookup", params={"url": "https://hh.kz/vacancy/1"}).status_code == 401
    assert client.get("/api/applications/lookup", headers=auth_headers).status_code == 422


def test_lookup_does_not_shadow_get_by_id(client, auth_headers, make_app):
    saved = make_app()
    assert client.get(f"/api/applications/{saved['id']}", headers=auth_headers).json()["id"] == saved["id"]
