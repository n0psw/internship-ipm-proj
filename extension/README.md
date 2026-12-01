# Browser extension: Save job

One click on a vacancy page (hh.kz, LinkedIn, a company site) adds it to the tracker with the
company, position, city, source and deadline already filled in.

- **Green check on the icon** when the open vacancy is already in your tracker (on hh.kz, hh.ru and
  LinkedIn), with the company and status in the tooltip.
- **Already saved?** The popup shows the status and two quick actions: *Mark as Applied* (then
  *Interview*) and *Follow up in 7 days*. No need to open the app.
- **Cover letter on hh.kz** (see below): the popup writes a letter for the vacancy and types it into the letter field.
- **Follow-up reminder** on the save form: tick the box to set the follow-up date a week out.

## Install (Chrome, Edge, Brave)

1. Open `chrome://extensions`, switch on **Developer mode**.
2. **Load unpacked** and pick this `extension/` folder.
3. Open the popup and log in with your tracker account.

The popup talks to `https://internship-ipm-proj.vercel.app` by default. For a local app open
**Server** in the popup and enter `http://localhost:8080` (Docker), `http://localhost:5173`
(`npm run dev`) or any other address of the app; the extension asks for permission once.
The address must serve `/api` (Vercel, nginx and the Vite dev server all proxy it).

## Cover letter on hh.kz

On an hh.kz vacancy the popup has a *Cover letter* block:

1. **Write a cover letter.** The vacancy text is read from the page and sent, with your **saved CV**, to the
   server, which writes a short letter (120-170 words) in the language of the vacancy. Nothing is invented from
   outside your CV, weak spots are not mentioned. Edit the draft in the popup.
2. **Open the letter field yourself** on hh (the response window, or «Написать сопроводительное» after you
   responded), or just click into the field.
3. **Fill the letter field.** The text is typed into the field and the field is outlined. If the field already
   has text it is kept until you press Fill a second time.
4. **You send the response.** The extension never clicks «Откликнуться» or any other button and never submits
   a form: on hh a click on «Откликнуться» can send the response at once, so that step is always yours.

Your CV must be saved once: in CV Lab, paste it and press **Save the CV above as my CV** (email, phone and
@handles are hidden before saving; **Delete it** removes it). The extension never sees the CV text: it only
sends the vacancy text, and the server uses the saved CV. hh already has your resume, so only the letter is needed.
Without a saved CV the popup says so and offers to open CV Lab. Each letter counts as one of the 20 daily AI requests.

How the field is found (`fill.js`): the focused text box, else a text box whose placeholder, label, name or
`data-qa` says cover letter (hh's own placeholder is «Ваше сопроводительное письмо…»), else the only text box of a
pop-up. Two equally likely fields: it asks you to click into the right one. The value is set with the native setter
and an `input` event, because React (which hh uses) ignores a plain `el.value = ...`.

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

**The badge and your privacy.** The background worker downloads your saved job links once (as match
keys, `GET /api/applications/keys`, refreshed every 5 minutes and after each change) and compares
the open tab with that list on your machine. The addresses of the pages you visit are never sent to
the server. `extension/lib.js` holds the same matching rules as `backend/job_urls.py`; both run
against `backend/tests/job_url_cases.json`, so they cannot drift apart unnoticed.

Permissions: `activeTab` + `scripting` (read the tab you click on), `storage` (token, server address,
the saved-links list), host access to the tracker server, and to **hh.kz, hh.ru and linkedin.com**
so the worker can see the address of those tabs for the badge. Other sites get no badge, only the
popup.

## Tests

```bash
cd extension
npm install
npm test
```

`extract.test.mjs` runs the parser on fixtures (`test/fixtures/hh-vacancy.html` is a trimmed copy
of a real hh.kz page). `popup.test.mjs` runs the popup against a fake `chrome` and server: login,
prefilled form, save, quick actions, expired session, server errors. `background.test.mjs` runs the
badge worker (cache refresh, several tabs at once, logged out, expired token, no addresses sent).
`lib.test.mjs` checks the match keys against the backend's shared cases. `fill.test.mjs` runs the letter filler (React field, no clicks, existing text kept, ambiguity).

## Known limits

- hh.kz sometimes geocodes a vacancy wrongly (a Dubai vacancy comes with the district "Сектор 3"). The
  location is what hh publishes; edit it in the popup if it looks off.
- The hh.kz response window needs a login, so it could not be opened for the tests: the filler is tested on
  pages shaped like it (hh's own placeholder strings, a React-controlled field) and on a real hh.kz vacancy page with
  a stand-in field. If hh renames things and the field is not found, click into it and press Fill.
- Cover letters are only offered on hh.kz vacancies for now.
- LinkedIn changes its CSS class names often and blocks automated requests, so those selectors
  are not verified against live pages. If they stop matching, the title fallback still works.
- Single-page sites that render the vacancy after load can be read too early. Click the icon after
  the page has finished loading.
- The badge works on hh.kz, hh.ru and LinkedIn only. On a company site, open the popup to see
  whether the vacancy is saved.
