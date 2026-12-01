import { parseInline, parseMarkdown } from '../utils/markdown'

function Inline({ text }) {
  return parseInline(text).map((p, i) => (p.bold ? <strong key={i}>{p.text}</strong> : <span key={i}>{p.text}</span>))
}

export default function Markdown({ text }) {
  return (
    <div className="md">
      {parseMarkdown(text).map((b, i) => {
        if (b.type === 'h') return b.level === 2 ? <h4 key={i}><Inline text={b.text} /></h4> : <h5 key={i}><Inline text={b.text} /></h5>
        if (b.type === 'hr') return <hr key={i} />
        if (b.type === 'ul') return <ul key={i}>{b.items.map((t, j) => <li key={j}><Inline text={t} /></li>)}</ul>
        if (b.type === 'ol') return <ol key={i}>{b.items.map((t, j) => <li key={j}><Inline text={t} /></li>)}</ol>
        return <p key={i}><Inline text={b.text} /></p>
      })}
    </div>
  )
}
