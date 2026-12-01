// The small part of Markdown the CV Lab answers use: "#" headings, "-" and "1." lists, **bold**, "---".
// Parsed into plain data and rendered with React elements, so no HTML from the AI is ever injected.

export function parseInline(text) {
  const parts = []
  String(text).split(/\*\*(.+?)\*\*/g).forEach((chunk, i) => {
    if (chunk) parts.push({ bold: i % 2 === 1, text: chunk })
  })
  return parts
}

export function parseMarkdown(source) {
  const blocks = []
  let paragraph = []
  let list = null

  const flushParagraph = () => {
    if (paragraph.length) blocks.push({ type: 'p', text: paragraph.join('\n') })
    paragraph = []
  }
  const flushList = () => {
    if (list) blocks.push(list)
    list = null
  }

  for (const raw of String(source ?? '').split('\n')) {
    const line = raw.trim()
    let m
    if (!line) {
      flushParagraph()
      flushList()
    } else if ((m = line.match(/^(#{1,4})\s+(.*)$/))) {
      flushParagraph()
      flushList()
      blocks.push({ type: 'h', level: Math.max(2, m[1].length), text: m[2] })
    } else if (/^[-*_]{3,}$/.test(line)) {
      flushParagraph()
      flushList()
      blocks.push({ type: 'hr' })
    } else if ((m = line.match(/^[-*•]\s+(.*)$/))) {
      flushParagraph()
      if (list?.type !== 'ul') flushList()
      list ||= { type: 'ul', items: [] }
      list.items.push(m[1])
    } else if ((m = line.match(/^\d+[.)]\s+(.*)$/))) {
      flushParagraph()
      if (list?.type !== 'ol') flushList()
      list ||= { type: 'ol', items: [] }
      list.items.push(m[1])
    } else {
      flushList()
      paragraph.push(line)
    }
  }
  flushParagraph()
  flushList()
  return blocks
}
