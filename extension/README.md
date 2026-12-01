# Browser extension: Save job

One click on a vacancy page (hh.kz, LinkedIn, a company site) adds it to the tracker with the
company, position, city, source and deadline already filled in. If the vacancy is already in the
tracker, the popup says so and shows its status instead.

## Install (Chrome, Edge, Brave)

1. Open `chrome://extensions`, switch on **Developer mode**.
2. **Load unpacked** and pick this `extension/` folder.
3. Open the popup and log in with your tracker account.

The popup talks to `https://internship-ipm-proj.vercel.app` by default. For a local app open
**Server** in the popup and enter `http://localhost:8080` (Docker), `http://localhost:5173`
(`npm run dev`) or any other address of the app; the extension asks for permission once.
The address must serve `/api` (Vercel, nginx and the Vite dev server all proxy it).

## How it reads a page

In order of trust (`extract.js`):

1. **schema.org `JobPosting`** (JSON-LD) in the page. hh.kz, Greenhouse, Lever and many company
   sites have it. It also gives the deadline (`validThrough`).
2. **The site's own markup**: hh.kz `data-qa` attributes and LinkedIn's top card.
3. **The page title** (`Role | Company | LinkedIn`, `og:site_name`). When only this is available the
   popup shows a hint to check the fields.

**Deadline.** Taken from `validThrough` when the employer set one. hh.kz writes `datePosted + 30 days` for
every vacancy, which is when the listing expires and not a deadline, so that value is left blank.

Pages that are not one vacancy (hh.kz search, company pages, the LinkedIn feed) are not read; the
popup asks you to open the vacancy itself.

The saved link is the vacancy itself, without search or campaign parameters. The backend compares
links with the same rules (`backend/job_urls.py`: `GET /api/applications/lookup?url=`), so
`almaty.hh.kz/vacancy/1?query=intern` and `hh.kz/vacancy/1` count as the same vacancy.

Permissions: `activeTab` + `scripting` (read the tab you click on, nothing else), `storage`
(token and server address), host access to the tracker server only.

## Tests

```bash
cd extension
npm install
npm test
```

`extract.test.mjs` runs the parser on fixtures (`test/fixtures/hh-vacancy.html` is a trimmed copy
of a real hh.kz page). `popup.test.mjs` runs the popup against a fake `chrome` and server: login,
prefilled form, save, "already saved", expired session, server errors.

## Known limits

- hh.kz sometimes geocodes a vacancy wrongly (a Dubai vacancy comes with the district "Сектор 3"). The
  location is what hh publishes; edit it in the popup if it looks off.
- LinkedIn changes its CSS class names often and blocks automated requests, so those selectors
  are not verified against live pages. If they stop matching, the title fallback still works.
- Single-page sites that render the vacancy after load can be read too early. Click the icon after
  the page has finished loading.
- The icon does not yet show on the toolbar whether the open page is already saved. That needs a
  background worker.
