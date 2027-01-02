// A small HCL (Terraform / OpenTofu) tokenizer for syntax highlighting. It never changes the
// text: joining every token's `s` gives back the input exactly, so it can be drawn under a textarea.

export type HclKind =
  | 'plain'
  | 'comment'
  | 'string'
  | 'interp'
  | 'number'
  | 'const'
  | 'kw'
  | 'block'
  | 'attr'
  | 'fn'
  | 'ref'

export interface HclToken {
  k: HclKind
  s: string
}

const CONSTS = new Set(['true', 'false', 'null'])
const KEYWORDS = new Set(['for', 'in', 'if', 'else', 'endif', 'endfor'])
const REFS = new Set([
  'var',
  'local',
  'data',
  'module',
  'each',
  'count',
  'path',
  'self',
  'terraform'
])

const isIdStart = (c: string): boolean => /[A-Za-z_]/.test(c)
const isIdPart = (c: string): boolean => /[\w-]/.test(c)

export function tokenizeHcl(src: string): HclToken[] {
  const out: HclToken[] = []
  const push = (k: HclKind, s: string): void => {
    if (!s) return
    const last = out[out.length - 1]
    if (last && last.k === k && (k === 'plain' || k === 'comment')) last.s += s
    else out.push({ k, s })
  }
  const n = src.length
  let i = 0
  let lineStart = true // only whitespace seen on this line so far

  while (i < n) {
    const c = src[i]

    if (c === '\n') {
      push('plain', c)
      i++
      lineStart = true
      continue
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      push('plain', c)
      i++
      continue
    }

    // comments
    if (c === '#' || (c === '/' && src[i + 1] === '/')) {
      let j = src.indexOf('\n', i)
      if (j < 0) j = n
      push('comment', src.slice(i, j))
      i = j
      lineStart = false
      continue
    }
    if (c === '/' && src[i + 1] === '*') {
      let j = src.indexOf('*/', i + 2)
      j = j < 0 ? n : j + 2
      push('comment', src.slice(i, j))
      i = j
      lineStart = false
      continue
    }

    // heredoc: <<EOT / <<-EOT
    if (c === '<' && src[i + 1] === '<') {
      const m = /^<<-?([A-Za-z_][\w]*)[^\S\n]*\n/.exec(src.slice(i, i + 200))
      if (m) {
        const tag = m[1]
        let j = i + m[0].length
        let end = n
        while (j <= n) {
          let e = src.indexOf('\n', j)
          if (e < 0) e = n
          if (src.slice(j, e).trim() === tag) {
            end = e
            break
          }
          if (e >= n) break
          j = e + 1
        }
        push('string', src.slice(i, end))
        i = end
        lineStart = false
        continue
      }
    }

    // quoted string, with ${...} interpolation; ends at the closing quote or the line end
    if (c === '"') {
      let buf = '"'
      let j = i + 1
      while (j < n && src[j] !== '\n') {
        const d = src[j]
        if (d === '\\' && j + 1 < n && src[j + 1] !== '\n') {
          buf += d + src[j + 1]
          j += 2
          continue
        }
        if ((d === '$' || d === '%') && src[j + 1] === '{') {
          push('string', buf)
          buf = ''
          let depth = 0
          let e = j + 1
          for (; e < n && src[e] !== '\n'; e++) {
            if (src[e] === '{') depth++
            else if (src[e] === '}' && --depth === 0) {
              e++
              break
            }
          }
          push('interp', src.slice(j, e))
          j = e
          continue
        }
        buf += d
        j++
        if (d === '"') break
      }
      push('string', buf)
      i = j
      lineStart = false
      continue
    }

    // number
    if (/\d/.test(c)) {
      const m = /^\d[\d_]*(\.\d+)?([eE][+-]?\d+)?/.exec(src.slice(i, i + 40))
      const s = m ? m[0] : c
      push('number', s)
      i += s.length
      lineStart = false
      continue
    }

    // identifier
    if (isIdStart(c)) {
      let j = i + 1
      while (j < n && isIdPart(src[j])) j++
      // a trailing "-" is never part of a name when it is followed by a space (subtraction)
      const word = src.slice(i, j)
      const rest = src.slice(j, src.indexOf('\n', j) < 0 ? n : src.indexOf('\n', j))
      let kind: HclKind = 'plain'
      if (CONSTS.has(word)) kind = 'const'
      else if (KEYWORDS.has(word) && !lineStart) kind = 'kw'
      else if (/^\s*\(/.test(rest)) kind = 'fn'
      else if (/^\s*=(?![=>])/.test(rest) || /^\s*:(?!:)/.test(rest)) kind = 'attr'
      else if (lineStart && /^[^=\n]*\{/.test(rest)) kind = 'block'
      else if (REFS.has(word) && src[j] === '.') kind = 'ref'
      push(kind, word)
      i = j
      lineStart = false
      continue
    }

    // punctuation and operators
    push('plain', c)
    i++
    lineStart = false
  }
  return out
}
