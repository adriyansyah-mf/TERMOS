/**
 * Snippet variables: `{{name}}` or `{{name:default}}` inside a snippet script.
 * The same name used twice is asked once.
 */
export interface SnippetVar {
  name: string
  default?: string
}

const RE = /\{\{\s*([A-Za-z_][\w-]*)\s*(?::([^}]*))?\}\}/g

export function snippetVars(script: string): SnippetVar[] {
  const seen = new Map<string, SnippetVar>()
  for (const m of script.matchAll(RE)) {
    const prev = seen.get(m[1])
    if (!prev) seen.set(m[1], { name: m[1], default: m[2]?.trim() })
    else if (prev.default === undefined && m[2] !== undefined) prev.default = m[2].trim()
  }
  return [...seen.values()]
}

/** Replace variables; a missing value falls back to the default, then to an empty string. */
export function fillSnippet(script: string, values: Record<string, string> = {}): string {
  // A default written on any occurrence applies to every occurrence of that name.
  const defaults = new Map(snippetVars(script).map((v) => [v.name, v.default]))
  return script.replace(RE, (_m, name: string) => values[name] ?? defaults.get(name) ?? '')
}
