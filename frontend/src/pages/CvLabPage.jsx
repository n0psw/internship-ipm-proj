import { useEffect, useRef, useState } from 'react'
import api, { errorMessage } from '../api/client'
import { streamCv } from '../api/cvStream'
import { maskContacts } from '../utils/maskContacts'
import { REWRITE_NOTES, TAILOR_NOTES, splitAnswer } from '../utils/splitAnswer'
import Markdown from '../components/Markdown'
import Navbar from '../components/Navbar'

const MIN_CV = 100
const MAX_CV = 15000
const EMPTY = { roast: '', rewrite: '', verdict: '', tailor: '' }
const NO_NOTES = { rewrite: '', tailor: '' }

function Copy({ text }) {
  const [done, setDone] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setDone(true)
      setTimeout(() => setDone(false), 1500)
    } catch {
      /* clipboard blocked: the text is selectable anyway */
    }
  }
  return (
    <button type="button" className="link-btn" onClick={copy} disabled={!text}>
      {done ? 'Copied' : 'Copy'}
    </button>
  )
}

function Step({ n, title, hint, children }) {
  return (
    <section className="lab-step" aria-label={title}>
      <header>
        <span className="lab-step-n">{n}</span>
        <div>
          <h3>{title}</h3>
          <p className="muted small">{hint}</p>
        </div>
      </header>
      <div className="lab-step-body">{children}</div>
    </section>
  )
}

export default function CvLabPage() {
  const [cv, setCv] = useState('')
  const [mask, setMask] = useState(true)
  const [mode, setMode] = useState('honest')
  const [vacancy, setVacancy] = useState('')
  const [applications, setApplications] = useState([])
  const [appId, setAppId] = useState('')
  const [results, setResults] = useState(EMPTY)
  const [notes, setNotes] = useState(NO_NOTES) // what the AI said about the rewritten / tailored CV
  const [running, setRunning] = useState(null)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const [status, setStatus] = useState(null)
  const abort = useRef(null)

  useEffect(() => {
    api.get('/cv/status').then((r) => setStatus(r.data)).catch(() => setStatus({ enabled: false, remaining: 0, daily_limit: 0 }))
    api.get('/applications').then((r) => setApplications(r.data)).catch(() => {})
    return () => abort.current?.abort()
  }, [])

  const set = (step, text) => setResults((r) => ({ ...r, [step]: text }))
  const prepare = (text) => (mask ? maskContacts(text) : text)

  // Steps 3 and 4 work on the rewritten CV when there is one (the user may have edited it).
  const working = results.rewrite.trim() ? results.rewrite : cv
  const cvOk = cv.trim().length >= MIN_CV && cv.length <= MAX_CV
  const outOfRequests = status && status.remaining <= 0
  const blocked = !status?.enabled || outOfRequests

  const run = async (step) => {
    setError('')
    setInfo('')
    const source = step === 'rewrite' || step === 'roast' ? cv : working
    const body = { cv_text: prepare(source), mode }
    if (step === 'tailor') body.vacancy_text = vacancy
    set(step, '')
    setNotes((n) => ({ ...n, [step]: '' }))
    setRunning(step)
    const controller = new AbortController()
    abort.current = controller
    let received = ''
    try {
      const { remaining } = await streamCv(step, body, {
        signal: controller.signal,
        onText: (piece) => {
          received += piece
          set(step, received)
        },
      })
      if (remaining != null) setStatus((s) => ({ ...s, remaining }))
      if (step === 'rewrite' || step === 'tailor') {
        // the CV goes into the box the user edits and copies, the notes are shown below it
        const { main, rest } = splitAnswer(received, step === 'rewrite' ? REWRITE_NOTES : TAILOR_NOTES)
        set(step, main)
        setNotes((n) => ({ ...n, [step]: rest }))
      }
    } catch (err) {
      if (err.name === 'AbortError') {
        setInfo('Stopped.')
      } else {
        setError(err.message || errorMessage(err, 'Something went wrong'))
        if (!err.keep) set(step, '') // a refused or failed answer is not worth keeping
        api.get('/cv/status').then((r) => setStatus(r.data)).catch(() => {})
      }
    } finally {
      setRunning(null)
      abort.current = null
    }
  }

  const noteVersion = async () => {
    const app = applications.find((a) => String(a.id) === appId)
    if (!app) return
    try {
      await api.patch(`/applications/${app.id}`, { cv_version: `Tailored for ${app.company}, ${new Date().toISOString().slice(0, 10)}` })
      setInfo(`Saved as the CV version of ${app.company}.`)
    } catch (err) {
      setError(errorMessage(err, 'Could not update the application'))
    }
  }

  const startOver = () => {
    abort.current?.abort()
    setResults(EMPTY)
    setNotes(NO_NOTES)
    setError('')
    setInfo('')
  }

  const busy = running !== null
  const Run = ({ step, label, disabled }) =>
    running === step ? (
      <button type="button" className="btn" onClick={() => abort.current?.abort()}>Stop</button>
    ) : (
      <button type="button" id={`btn-${step}`} className="btn btn-primary" onClick={() => run(step)} disabled={busy || blocked || !cvOk || disabled}>
        {label}
      </button>
    )

  return (
    <div className="app-shell">
      <Navbar />
      <main className="page">
        <section className="board-intro">
          <h1>CV Lab</h1>
          <p className="muted">
            Four steps from a recruiter’s point of view: an honest critique, a rewrite in the language recruiters read,
            a recruiter’s first impression, and a version tailored to one vacancy. Nothing is invented: where a number is missing, you will be asked for the real one.
          </p>
        </section>

        <div className="notice notice-info lab-privacy" role="note">
          <span>
            Your CV text is sent to OpenAI to produce the answer. We do not store it. Email, phone and @handles are hidden before sending
            (you can switch that off below). Do not paste anything you would not show a recruiter.
          </span>
        </div>

        {status && !status.enabled && (
          <div className="notice notice-error" role="alert">
            <span>The AI service is not set up on this server: the site owner needs to set OPENAI_API_KEY.</span>
          </div>
        )}
        {error && (
          <div className="notice notice-error" role="alert">
            <span>{error}</span>
            <button className="link-btn" onClick={() => setError('')}>Dismiss</button>
          </div>
        )}
        {info && (
          <div className="notice notice-info" role="status">
            <span>{info}</span>
            <button className="link-btn" onClick={() => setInfo('')}>Dismiss</button>
          </div>
        )}

        <section className="lab-cv">
          <div className="field">
            <label htmlFor="cv-text">Your CV</label>
            <textarea id="cv-text" rows={14} value={cv} placeholder="Paste the text of your CV here" onChange={(e) => setCv(e.target.value)} />
          </div>
          <div className="lab-cv-foot">
            <label className="check">
              <input type="checkbox" checked={mask} onChange={(e) => setMask(e.target.checked)} /> Hide email, phone and @handles before sending
            </label>
            <span className="grow" />
            <span className={`muted small${cv.length > MAX_CV ? ' lab-over' : ''}`}>
              {cv.length} / {MAX_CV} characters{cv.trim().length > 0 && cv.trim().length < MIN_CV ? ` (at least ${MIN_CV})` : ''}
            </span>
            {status?.enabled && (
              <span className="muted small" id="lab-remaining">{status.remaining} of {status.daily_limit} requests left today</span>
            )}
            <button type="button" className="link-btn" onClick={startOver} disabled={!Object.values(results).some(Boolean) && !running}>Start over</button>
          </div>
        </section>

        <div className="lab-steps">
          <Step n={1} title="Roast my CV" hint="What a recruiter would pick on. No rewriting yet.">
            <div className="lab-actions">
              <div className="segmented" role="group" aria-label="Tone">
                {[['honest', 'Honest'], ['roast', 'Roast']].map(([value, label]) => (
                  <button key={value} type="button" className={`segment${mode === value ? ' is-active' : ''}`} aria-pressed={mode === value} onClick={() => setMode(value)} disabled={busy}>
                    {label}
                  </button>
                ))}
              </div>
              <Run step="roast" label="Analyze my CV" />
            </div>
            {results.roast && <div className="lab-result" id="result-roast"><Markdown text={results.roast} /></div>}
          </Step>

          <Step n={2} title="Rewrite for recruiters" hint="Results instead of duties, specifics instead of general words. Edit the text: the next steps use it.">
            <div className="lab-actions"><Run step="rewrite" label="Rewrite my CV" /></div>
            {results.rewrite && (
              <div className="lab-result" id="result-rewrite">
                <div className="lab-result-head">
                  <span className="muted small">Fill in the [add a number] hints with real values. Contacts show as [EMAIL] and [PHONE]: add them back.</span>
                  <Copy text={results.rewrite} />
                </div>
                <textarea rows={16} value={results.rewrite} onChange={(e) => set('rewrite', e.target.value)} aria-label="Rewritten CV" readOnly={running === 'rewrite'} />
                {notes.rewrite && <div className="lab-notes" id="notes-rewrite"><Markdown text={notes.rewrite} /></div>}
              </div>
            )}
          </Step>

          <Step
            n={3}
            title="Recruiter’s first impression"
            hint={`An AI’s opinion on the text of your CV, not a forecast and not a real recruiter’s decision. Uses ${results.rewrite.trim() ? 'your rewritten CV' : 'your original CV'}.`}
          >
            <div className="lab-actions"><Run step="verdict" label="Read my CV like a recruiter" /></div>
            {results.verdict && (
              <div className="lab-result" id="result-verdict">
                <Markdown text={results.verdict} />
                <p className="muted small">The AI knows nothing about any real company or hiring decision. Treat “what gets in the way” as the useful part.</p>
              </div>
            )}
          </Step>

          <Step n={4} title="Tailor to a vacancy" hint="Paste the vacancy text. Relevant experience moves up, the rest is toned down.">
            <div className="field">
              <label htmlFor="vacancy-text">Vacancy text</label>
              <textarea id="vacancy-text" rows={8} value={vacancy} placeholder="Paste the description of the vacancy" onChange={(e) => setVacancy(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="vacancy-app">For which application (optional)</label>
              <select id="vacancy-app" value={appId} onChange={(e) => setAppId(e.target.value)}>
                <option value="">None</option>
                {applications.map((a) => (
                  <option key={a.id} value={a.id}>{a.company}: {a.position}</option>
                ))}
              </select>
            </div>
            <div className="lab-actions"><Run step="tailor" label="Tailor my CV" disabled={vacancy.trim().length < 50} /></div>
            {results.tailor && (
              <div className="lab-result" id="result-tailor">
                <div className="lab-result-head">
                  <span className="muted small">Edit the tailored CV if needed, then copy it. Below: what it covers and where the gap is.</span>
                  <Copy text={results.tailor} />
                </div>
                <textarea rows={14} value={results.tailor} onChange={(e) => set('tailor', e.target.value)} aria-label="Tailored CV" readOnly={running === 'tailor'} />
                {notes.tailor && <div className="lab-notes" id="notes-tailor"><Markdown text={notes.tailor} /></div>}
                {appId && running !== 'tailor' && (
                  <button type="button" className="btn" onClick={noteVersion}>Note it as the CV version of this application</button>
                )}
              </div>
            )}
          </Step>
        </div>
      </main>
    </div>
  )
}
