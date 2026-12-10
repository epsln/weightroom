export const norm = (s: string) => s.toLowerCase().replace(/[()\-_,.]/g, ' ').replace(/\s+/g, ' ').trim()

/** Every word of the query must start a word of the name (or appear in it). Lower = better. */
export function matchScore(name: string, query: string): number | null {
  const n = norm(name)
  const q = norm(query)
  if (!q) return 0
  if (n === q) return 0
  if (n.startsWith(q)) return 1
  const words = n.split(' ')
  let score = 2
  for (const t of q.split(' ')) {
    if (words.some((w) => w.startsWith(t))) continue
    if (n.includes(t)) score = 3
    else return null
  }
  return score
}
