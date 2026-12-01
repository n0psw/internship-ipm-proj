# Internship Tracker

One place for every internship application: a Kanban board, deadlines, follow-ups,
interview dates, contacts, notes and status history.

- **Frontend:** React 18 + Vite (`frontend/`)
- **Backend:** FastAPI + SQLAlchemy + Alembic (`backend/`)
- **Database:** PostgreSQL 16 in Docker; SQLite for quick local runs and tests (`DATABASE_URL`)
- **Docker:** `docker-compose.yml` runs db + backend + frontend (nginx) together
- **Auth:** email + password (bcrypt), JWT bearer tokens
- **Browser extension:** `extension/`, saves the vacancy on the open tab in one click
  (hh.kz, LinkedIn, company sites), marks saved vacancies with a check on the icon. See
  [extension/README.md](extension/README.md).
- **CV Lab:** a recruiter's view on a CV in four steps (critique or roast, rewrite, recruiter's first impression,
  tailor to a vacancy), powered by the ChatGPT API.
- **Community board:** students share a vacancy from their tracker and others copy it into theirs
  in one click.

## Run with Docker (recommended)

Needs Docker with Compose. One command starts PostgreSQL, the API and the web app.

```bash
cp .env.example .env      # set SECRET_KEY and POSTGRES_PASSWORD (see the comments inside)
docker compose up --build
```

- App: http://localhost:8080 (nginx serves the React build and proxies `/api` to the backend)
- API docs: http://localhost:8080/docs
- The backend applies Alembic migrations on every start.
- Demo data (`demo@example.com` / `demo12345`): `docker compose exec backend python seed.py`
  (add `--reset` to recreate it).
- Database shell: `docker compose exec db psql -U internship`
- Stop: `docker compose down`. Add `-v` to also delete the database volume.

Postgres is published on `127.0.0.1:5432` only, so you can use `psql` or run the tests
against it (see Tests). Change ports with `APP_PORT` and `POSTGRES_PORT` in `.env`.

## Run locally without Docker

### Backend

```bash
cd backend
python -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
cp .env.example .env          # then set SECRET_KEY (see the comment inside)
alembic upgrade head          # create / update the schema
python seed.py                # optional: demo@example.com / demo12345 with sample data
uvicorn main:app --reload --port 8000
```

API docs are served at http://localhost:8000/docs.

A database created before Alembic was added already has the first three tables.
Mark it as up to date with the first migration, then upgrade:
`alembic stamp 0001 && alembic upgrade head`.

### Frontend

```bash
cd frontend
npm install
npm run dev                   # http://localhost:5173, /api is proxied to port 8000
```

## Tests

```bash
cd backend
pytest
```

By default the tests use a temporary SQLite file. To run the same tests on PostgreSQL,
start the `db` service, create a dedicated database (its tables are dropped and recreated,
so the name must contain `test`) and pass its URL:

```bash
docker compose up -d db
docker compose exec db psql -U internship -c "CREATE DATABASE internship_test"
TEST_DATABASE_URL=postgresql://internship:<POSTGRES_PASSWORD>@localhost:5432/internship_test pytest
```

Covers registration and login, validation, per-user data isolation, status history,
UTC timestamps, search and filters, the dashboard numbers, Alembic migrations and the
demo seed. Tests are grouped by user story: `test_auth.py` (US-01/02),
`test_applications.py` (US-03..07, US-09), `test_dashboard.py` (US-08/10),
`test_infrastructure.py` (migrations, seed, CORS), `test_job_lookup.py` (job link matching and the
saved-links list for the browser extension), `test_board.py` (community board), `test_cv.py`, `test_letter.py` and `test_ai_sdk.py` (CV Lab).

Frontend helpers (CSV export, date handling) have plain Node tests, no extra packages:

```bash
cd frontend
npm test
```

For Postman, import `backend/docs/openapi.json`, or point Postman at
http://localhost:8000/openapi.json. Regenerate the file after changing the API:

```bash
python -c "import json; from main import app; json.dump(app.openapi(), open('docs/openapi.json','w'), indent=2)"
```

## Community board

Open an application that has a job link and press **Share to board** (optionally with a tip). The
page *Community board* lists what others shared, with search and a location filter; **Save to my
tracker** copies it as a `Saved` application, and vacancies you already track are marked.

- Only the company, position, location, link, deadline and your tip are shared. Notes, contacts,
  CV version and status stay private, and posts are anonymous (the sharer is stored for moderation
  but never sent to other users).
- One post per vacancy: the same link, even with tracking parameters or from another hh.kz
  subdomain, cannot be posted twice.
- Moderation: three reports from different students hide a post; you can withdraw your own. At most
  10 shares per student per day.
- API: `GET/POST /api/board`, `DELETE /api/board/{id}`, `POST /api/board/{id}/save`,
  `POST /api/board/{id}/report` (tables are created by migration `0003`).

## CV Lab (ChatGPT API)

Page *CV Lab*: paste a CV and go through four steps. **1. Roast my CV** (an honest critique, or a roast with
jokes, no rewriting), **2. Rewrite for recruiters** (results instead of duties; nothing is invented, where a
number is missing you get a `[add a number]` hint), **3. Recruiter's first impression** (an AI's opinion on the CV text, not a forecast: 3 strengths, best role,
yes or no) and **4. Tailor to a vacancy** (paste the vacancy text, optionally note the result as the CV
version of one of your applications) and **5. Cover letter** (a short letter for the vacancy from step 4, in the
language of the vacancy; the browser extension does the same on hh.kz and types it into the letter field, never
sending anything). The answer streams in as it is written.

Set it up (this is all that is needed):

1. Create a key at <https://platform.openai.com/api-keys> and add credit to the account.
2. Put it in `backend/.env` (or in `.env` for Docker, or in the Render environment): `OPENAI_API_KEY=sk-...`
3. Restart the backend. The page shows "N of 20 requests left today" when it works and
   "not set up" when the key is missing.

- **Cost.** The default model `gpt-6-luna` is the cheapest ($0.10 in / $0.50 out per 1M tokens): a request is
  about 0.2 cents. If the writing is not good enough set `CV_MODEL=gpt-6.1-terra` ($1 / $5) or
  `gpt-6.2-sol` ($2 / $10). `AI_DAILY_LIMIT` (default 20) caps requests per student per day.
- **Privacy.** The CV text goes to OpenAI with `store=false` and a hashed user id; we store no text, only
  a counter row per request (for the limit). Email, phone and @handles are replaced by placeholders in the
  browser before sending (switchable). Nothing the user wrote is logged. **One exception, on purpose:** the
  student can press *Save the CV above as my CV* so that cover letters (and the browser extension) work without
  pasting it again. It is stored with contacts hidden, one per student, and *Delete it* removes it.
- **API:** `POST /api/cv/{roast,rewrite,verdict,tailor}`, `POST /api/cv/letter`, `GET /api/cv/status`,
  `GET /api/profile`, `PUT /api/profile/cv`, `DELETE /api/profile` (table `user_profiles`, migration `0005`).
- **Prompts** are in `backend/cv_prompts.py`, the OpenAI calls in `backend/ai.py` (one file).
- **Tests** do not need a key: `test_cv.py` fakes the client, `test_ai_sdk.py` runs the real SDK against a
  local server that speaks the Responses API.
- Streaming works through the Vite dev server and nginx (Docker). Behind Vercel's `/api` rewrite the
  answer may arrive in one piece instead of word by word, which still works.

## Configuration

| Variable | Where | Purpose |
|---|---|---|
| `SECRET_KEY` | backend | Signs JWTs. Required, no default. |
| `DATABASE_URL` | backend | `sqlite:///./internship_tracker.db` (default) or a `postgresql://` URL (set automatically by Docker Compose). |
| `OPENAI_API_KEY` | backend | Enables CV Lab. Optional: `CV_MODEL`, `CV_REASONING_EFFORT`, `AI_DAILY_LIMIT`. |
| `CORS_ORIGINS` | backend | Comma-separated frontend origins allowed to call the API. |

## Status pipeline

`Saved` to `Applied` to `Interview` to `Offer` or `Rejected`. Any status can be set from
the application drawer or by dragging a card between columns. Every change is stored in
`status_history` with its timestamp.

Response rate on the overview is the share of submitted applications (anything past
Saved) that reached Interview or Offer at any point.
