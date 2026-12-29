import type { HighlighterCore, LanguageRegistration, ThemedToken } from 'shiki/core'

type Loader = () => Promise<{ default: LanguageRegistration[] }>

/** What people can pick from. Each grammar downloads only when a message needs it. */
export const LANGUAGES: Record<string, { label: string; load?: Loader }> = {
  text: { label: 'Plain text' },
  javascript: { label: 'JavaScript', load: () => import('shiki/langs/javascript.mjs') },
  typescript: { label: 'TypeScript', load: () => import('shiki/langs/typescript.mjs') },
  tsx: { label: 'JSX / TSX', load: () => import('shiki/langs/tsx.mjs') },
  python: { label: 'Python', load: () => import('shiki/langs/python.mjs') },
  html: { label: 'HTML', load: () => import('shiki/langs/html.mjs') },
  css: { label: 'CSS', load: () => import('shiki/langs/css.mjs') },
  json: { label: 'JSON', load: () => import('shiki/langs/json.mjs') },
  bash: { label: 'Shell', load: () => import('shiki/langs/bash.mjs') },
  sql: { label: 'SQL', load: () => import('shiki/langs/sql.mjs') },
  java: { label: 'Java', load: () => import('shiki/langs/java.mjs') },
  c: { label: 'C', load: () => import('shiki/langs/c.mjs') },
  cpp: { label: 'C++', load: () => import('shiki/langs/cpp.mjs') },
  csharp: { label: 'C#', load: () => import('shiki/langs/csharp.mjs') },
  go: { label: 'Go', load: () => import('shiki/langs/go.mjs') },
  rust: { label: 'Rust', load: () => import('shiki/langs/rust.mjs') },
  php: { label: 'PHP', load: () => import('shiki/langs/php.mjs') },
  ruby: { label: 'Ruby', load: () => import('shiki/langs/ruby.mjs') },
  kotlin: { label: 'Kotlin', load: () => import('shiki/langs/kotlin.mjs') },
  swift: { label: 'Swift', load: () => import('shiki/langs/swift.mjs') },
  dart: { label: 'Dart', load: () => import('shiki/langs/dart.mjs') },
  yaml: { label: 'YAML', load: () => import('shiki/langs/yaml.mjs') },
  markdown: { label: 'Markdown', load: () => import('shiki/langs/markdown.mjs') },
}

const ALIASES: Record<string, string> = {
  js: 'javascript',
  ts: 'typescript',
  jsx: 'tsx',
  py: 'python',
  sh: 'bash',
  shell: 'bash',
  'c++': 'cpp',
  cs: 'csharp',
  'c#': 'csharp',
  golang: 'go',
  rs: 'rust',
  rb: 'ruby',
  kt: 'kotlin',
  yml: 'yaml',
  md: 'markdown',
}

export function languageFor(tag: string): string {
  const name = tag.toLowerCase()
  const known = ALIASES[name] ?? name
  return known in LANGUAGES ? known : 'text'
}

let core: Promise<HighlighterCore> | undefined

export async function highlight(code: string, lang: string): Promise<ThemedToken[][] | null> {
  const load = LANGUAGES[lang]?.load
  if (!load) return null
  core ??= Promise.all([
    import('shiki/core'),
    import('shiki/engine/javascript'),
    import('shiki/themes/github-light-high-contrast.mjs'),
    import('shiki/themes/github-dark.mjs'),
  ]).then(([shiki, engine, light, dark]) =>
    shiki.createHighlighterCore({
      engine: engine.createJavaScriptRegexEngine({ forgiving: true }),
      themes: [light.default, dark.default],
      langs: [],
    }),
  )
  const highlighter = await core
  await highlighter.loadLanguage((await load()).default)
  return highlighter.codeToTokens(code, {
    lang,
    themes: { light: 'github-light-high-contrast', dark: 'github-dark' },
    defaultColor: 'light-dark()',
  }).tokens
}
