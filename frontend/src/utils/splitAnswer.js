// The rewrite and tailor answers are "the CV, then notes about it". The CV part is what the user
// edits and copies, so it is separated from the notes at the first known notes heading.

export const REWRITE_NOTES = ['Что изменено', 'What changed']
export const TAILOR_NOTES = ['Лучше всего отвечает', 'Где остаётся разрыв', 'Best matches', 'Where the gap']

export function splitAnswer(text, headings) {
  const source = String(text ?? '')
  const re = new RegExp(`^#{1,3}\\s*(?:${headings.join('|')})`, 'im')
  const m = re.exec(source)
  if (!m) return { main: source.trim(), rest: '' }
  return { main: source.slice(0, m.index).trim(), rest: source.slice(m.index).trim() }
}
