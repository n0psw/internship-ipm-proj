import { useCallback, useEffect, useRef, useState } from 'react'
import api, { errorMessage } from '../api/client'
import useDebounced from '../hooks/useDebounced'
import { formatDay, isPastDay, timeAgo } from '../utils/dates'
import Navbar from '../components/Navbar'

const PAGE_SIZE = 30

function PostCard({ post, busy, confirm, onSave, onAsk, onCancel, onReport, onWithdraw }) {
  const overdue = isPastDay(post.deadline)
  return (
    <article className="post" aria-label={`${post.company}, ${post.position}`}>
      <header>
        <h3 className="card-company">{post.company}</h3>
        <p className="card-position">{post.position}</p>
      </header>

      <dl className="post-facts">
        {post.location && <div><dt>Location</dt><dd>{post.location}</dd></div>}
        {post.deadline && (
          <div className={overdue ? 'is-alert' : ''}>
            <dt>Deadline</dt>
            <dd className="mono">{formatDay(post.deadline)}{overdue && ' (passed)'}</dd>
          </div>
        )}
        {post.source && <div><dt>Found on</dt><dd>{post.source}</dd></div>}
      </dl>

      {post.comment && <p className="post-comment">{post.comment}</p>}

      <p className="muted small post-meta">
        Shared {timeAgo(post.created_at)}
        {post.saves > 0 && ` · saved by ${post.saves} ${post.saves === 1 ? 'student' : 'students'}`}
      </p>

      <footer className="post-actions">
        {confirm === 'report' || confirm === 'withdraw' ? (
          <>
            <span className="small">{confirm === 'report' ? 'Report as spam or a dead link?' : 'Remove it from the board?'}</span>
            <span className="grow" />
            <button className="btn" onClick={onCancel} disabled={busy}>No</button>
            <button className="btn btn-danger" onClick={confirm === 'report' ? onReport : onWithdraw} disabled={busy}>Yes</button>
          </>
        ) : (
          <>
            {post.saved ? (
              <span className="saved-flag" role="status">In your tracker</span>
            ) : (
              <button className="btn btn-primary" onClick={onSave} disabled={busy}>Save to my tracker</button>
            )}
            <a className="link-btn" href={post.job_url} target="_blank" rel="noreferrer noopener">View vacancy</a>
            <span className="grow" />
            {post.mine ? (
              <button className="link-btn" onClick={() => onAsk('withdraw')} disabled={busy}>Withdraw</button>
            ) : post.reported ? (
              <span className="muted small">Reported</span>
            ) : (
              <button className="link-btn" onClick={() => onAsk('report')} disabled={busy}>Report</button>
            )}
          </>
        )}
      </footer>
    </article>
  )
}

export default function BoardPage() {
  const [posts, setPosts] = useState([])
  const [loading, setLoading] = useState(true)
  const [hasMore, setHasMore] = useState(false)
  const [notice, setNotice] = useState({ text: '', kind: 'error' })
  const [filters, setFilters] = useState({ search: '', location: '' })
  const [busyId, setBusyId] = useState(null)
  const [confirm, setConfirm] = useState({ id: null, kind: null })

  const search = useDebounced(filters.search)
  const location = useDebounced(filters.location)
  const requestId = useRef(0)

  const load = useCallback(async (offset) => {
    const id = ++requestId.current
    const params = { limit: PAGE_SIZE, offset }
    if (search.trim()) params.search = search.trim()
    if (location.trim()) params.location = location.trim()
    try {
      const res = await api.get('/board', { params })
      if (id !== requestId.current) return // an older request finished late
      setPosts((prev) => (offset === 0 ? res.data : [...prev, ...res.data]))
      setHasMore(res.data.length === PAGE_SIZE)
    } catch (err) {
      if (id === requestId.current) setNotice({ text: errorMessage(err, 'Could not load the board'), kind: 'error' })
    } finally {
      if (id === requestId.current) setLoading(false)
    }
  }, [search, location])

  useEffect(() => {
    load(0)
  }, [load])

  const patch = (id, change) => setPosts((prev) => prev.map((p) => (p.id === id ? { ...p, ...change } : p)))

  const act = async (post, run) => {
    setBusyId(post.id)
    setNotice({ text: '', kind: 'error' })
    try {
      await run()
    } catch (err) {
      setNotice({ text: errorMessage(err, 'Something went wrong'), kind: 'error' })
      if (err.response?.status === 409 && err.response?.data?.detail === 'Already in your tracker') patch(post.id, { saved: true })
      if (err.response?.status === 404) setPosts((prev) => prev.filter((p) => p.id !== post.id)) // gone meanwhile
    } finally {
      setBusyId(null)
      setConfirm({ id: null, kind: null })
    }
  }

  const save = (post) =>
    act(post, async () => {
      await api.post(`/board/${post.id}/save`)
      patch(post.id, { saved: true, saves: post.saves + 1 })
      setNotice({ text: `${post.company} was added to My applications as Saved.`, kind: 'info' })
    })

  const report = (post) =>
    act(post, async () => {
      const res = await api.post(`/board/${post.id}/report`)
      if (res.data.hidden) setPosts((prev) => prev.filter((p) => p.id !== post.id))
      else patch(post.id, { reported: true })
      setNotice({ text: 'Thanks, we will not show you reports twice.', kind: 'info' })
    })

  const withdraw = (post) =>
    act(post, async () => {
      await api.delete(`/board/${post.id}`)
      setPosts((prev) => prev.filter((p) => p.id !== post.id))
      setNotice({ text: 'Removed from the board.', kind: 'info' })
    })

  const isFiltered = Boolean(filters.search || filters.location)

  return (
    <div className="app-shell">
      <Navbar />
      <main className="page">
        <section className="board-intro">
          <h1>Community board</h1>
          <p className="muted">
            Vacancies other students found. Save one to your tracker in a click. To add yours, open an
            application in My applications and press “Share to board”. Posts are anonymous.
          </p>
        </section>

        {notice.text && (
          <div className={`notice ${notice.kind === 'info' ? 'notice-info' : 'notice-error'}`} role={notice.kind === 'info' ? 'status' : 'alert'}>
            <span>{notice.text}</span>
            <button className="link-btn" onClick={() => setNotice({ text: '', kind: 'error' })}>Dismiss</button>
          </div>
        )}

        <form className="board-filters" onSubmit={(e) => e.preventDefault()} role="search">
          <div className="field field-search">
            <label htmlFor="board-search">Search</label>
            <input id="board-search" type="search" placeholder="Company or position" value={filters.search}
              onChange={(e) => setFilters((f) => ({ ...f, search: e.target.value }))} />
          </div>
          <div className="field">
            <label htmlFor="board-location">Location</label>
            <input id="board-location" type="text" placeholder="Any" value={filters.location}
              onChange={(e) => setFilters((f) => ({ ...f, location: e.target.value }))} />
          </div>
          {isFiltered && (
            <button type="button" className="link-btn" onClick={() => setFilters({ search: '', location: '' })}>Clear filters</button>
          )}
        </form>

        {loading ? (
          <p className="muted" aria-live="polite">Loading</p>
        ) : posts.length === 0 ? (
          <section className="no-results" role="status">
            {isFiltered ? (
              <p>No shared vacancies match your search.</p>
            ) : (
              <>
                <p><strong>Nothing here yet.</strong></p>
                <p>Be the first: open one of your applications that has a job link and press “Share to board”.</p>
              </>
            )}
          </section>
        ) : (
          <>
            <div className="posts" id="board-posts">
              {posts.map((post) => (
                <PostCard
                  key={post.id}
                  post={post}
                  busy={busyId === post.id}
                  confirm={confirm.id === post.id ? confirm.kind : null}
                  onSave={() => save(post)}
                  onAsk={(kind) => setConfirm({ id: post.id, kind })}
                  onCancel={() => setConfirm({ id: null, kind: null })}
                  onReport={() => report(post)}
                  onWithdraw={() => withdraw(post)}
                />
              ))}
            </div>
            {hasMore && (
              <div className="posts-more">
                <button className="btn" onClick={() => load(posts.length)}>Load more</button>
              </div>
            )}
          </>
        )}
      </main>
    </div>
  )
}
