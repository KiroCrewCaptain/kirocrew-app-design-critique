/**
 * The report as a file: Markdown to paste into a pull request or a ticket, and
 * JSON for another tool. Both are pure functions over the report on screen, with
 * no model call, so the file says what the page says.
 *
 * The ordering and step rules live here and the page imports them, so the screen
 * and the file cannot drift apart.
 */
import { SEV, sevOf } from './constants'
import { fmtNumber, t as i18nT } from './i18n'
import type { Finding, Report, ReportScreen, Screen, SeverityKey } from './types'

// ── what the page and the file share ────────────────────────────────────────

export const bySev = (a: Finding, b: Finding) => sevOf(a.severity).rank - sevOf(b.severity).rank
export const stepOf = (f: Finding) => (Array.isArray(f.steps) && f.steps.length ? f.steps[0] : 1)
export const isFlowFinding = (f: Finding) => f.scope === 'flow' || (Array.isArray(f.steps) && f.steps.length > 1)

/**
 * Every step a finding involves, in order and once each: `1, 4`.
 *
 * The page's badge shows a range (`1–4`), which is fine beside the screens. Away
 * from them it would send the reader to steps 2 and 3, so a file names each one.
 */
export const stepList = (f: Finding): string =>
  [...new Set(Array.isArray(f.steps) ? f.steps : [])].sort((a, b) => a - b).join(', ')

export function findingFields(
  f: Finding, screens: Screen[], text: (s: string | undefined) => string,
): Array<{ label?: string; value: string }> {
  const steps = (): string => {
    if (screens.length < 2) return ''
    if (isFlowFinding(f)) {
      const range = stepList(f)
      return range && i18nT('findingRow.steps_range', { range })
    }
    const on = screens.find(s => s.step === stepOf(f))
    // A step the flow does not have: the page draws no row for it, and there is no screen to name.
    return on ? i18nT('designCritiquePage.step_n', { n: fmtNumber(on.step) }) + ' · ' + (text(on.label) || i18nT('utils.screen_fallback')) : ''
  }
  return [
    { value: steps() },
    { label: i18nT('findingRow.where'), value: text(f.location) },
    { label: i18nT('findingRow.what_i_saw'), value: text(f.evidence) },
    // FindingRow's rule: only an accessibility fix is stated as a fix.
    { label: /accessib/i.test(f.category || '') ? i18nT('findingRow.fix') : i18nT('findingRow.suggestion'), value: text(f.fix) },
    // Joined before `text` sees it: a `$` in one rule can pair with one in the next.
    { label: i18nT('findingRow.based_on'), value: text((f.rules || []).filter(r => r.trim()).join('; ')) },
  ].filter(field => field.value)
}

// ── image paths ─────────────────────────────────────────────────────────────

/** A screen that can name an image on disk: the page's own (`url`, which carries
 *  the path) or the one the critic reported (`path`). */
type NamedImage = Partial<Screen> & ReportScreen

export const imagesOf = (report: Report, screens: Screen[]): NamedImage[] =>
  [...screens, ...(report.screens || []).map((s, i) => ({ ...s, step: s.step ?? i + 1 }))]

/** The disk path behind a `/api/file-raw?path=…` url; '' for any other url. */
function pathInUrl(url: string | undefined): string {
  const query = (url || '').indexOf('?')
  return query < 0 ? '' : new URLSearchParams((url as string).slice(query)).get('path') || ''
}

/**
 * A path the critic reported is its own echo, and it can be a placeholder or a
 * bare word. Replacing a word like `screen` everywhere would garble the text, so
 * only something shaped like a path to an image counts.
 */
const REPORTED_IMAGE_PATH = /[\\/][^\\/]*\.(?:png|jpe?g|webp|gif|avif|bmp|svg|hei[cf]|tiff?)$/i

const SLASH = '(?:[\\\\/]|%2f|%5c)'

/** Characters a model swaps for one another when it copies a name. */
const ALIKE = ['\'‘’', '"“”', '-–—']

/** One character of a path as the critic may write it: itself, escaped for
 *  Markdown or percent-encoded, and with its accent as a separate character,
 *  which is how a Mac can store it (`é` is then `e%CC%81` in an address). */
function charPattern(c: string): string {
  if (/[a-z0-9]/i.test(c)) return c
  // Any run of whitespace: a line break here would be a space again in the file.
  // A Mac screenshot has a narrow no-break space before `PM`, and a Japanese
  // keyboard types a wide one.
  if (c === ' ') return '(?:\\\\?\\s|%20|%c2%a0|%e2%80%af|%e3%80%80)+'
  const alike = ALIKE.find(group => group.includes(c))
  return alike ? '(?:' + [...alike].map(spellings).join('|') + ')' : spellings(c)
}

function spellings(c: string): string {
  const literal = c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const encoded = [...new TextEncoder().encode(c)].map(b => '%' + b.toString(16).padStart(2, '0')).join('')
  const apart = [...c.normalize('NFD')]
  return '(?:\\\\?' + literal + '|' + encoded + (apart.length > 1 ? '|' + apart.map(charPattern).join('') : '') + ')'
}

/**
 * One path, however the critic may have spelled it. The prompt itself sends a
 * Windows path with `/` in one place and `\` in another, and escapes it as
 * `mdImageDest` does; the reply can add Markdown escapes or a `file://` address,
 * and Git Bash and WSL write `C:` as `/c` and `/mnt/c`.
 */
function pathPattern(path: string): RegExp {
  const partPattern = (part: string, i: number) => {
    const drive = i === 0 && /^([a-z]):$/i.exec(part)
    return drive ? `(?:${drive[1]}(?::|%3a)|/(?:mnt/)?${drive[1]})` : [...part].map(charPattern).join('')
  }
  // As it is stored too: some keyboards type a letter that is neither of the
  // forms `normalize` gives.
  const body = '(?:' + [...new Set([path.normalize('NFC'), path])].map(form =>
    form.replace(/\s+/g, ' ').split(/[\\/]+/).map(partPattern).join(SLASH + '+')).join('|') + ')'
  // A path that starts with a slash is tried once per run of slashes, not at each
  // one: a long run would otherwise take seconds.
  return new RegExp((/^[\\/]/.test(path) ? `(?:file:|(?<!${SLASH}))` : `(?:file:${SLASH}+)?`) + body, 'gi')
}

/**
 * `text` with the screen's name in place of every known path of a critiqued
 * image. An absolute path carries the person's user name, and the file is made to
 * be posted somewhere. Removing the `path` field alone would not do: the prompt
 * gives the critic the paths, so any sentence it writes can quote one.
 */
export function withoutImagePaths(text: string, screens: NamedImage[]): string {
  const known = screens.flatMap(s => {
    const reported = s.path && REPORTED_IMAGE_PATH.test(s.path) ? s.path : ''
    return [pathInUrl(s.url), reported].filter(Boolean).map(path => ({ path, pattern: pathPattern(path), screen: s }))
    // Longest first, so a path that another one starts with cannot cut it short.
  }).sort((a, b) => b.path.length - a.path.length)

  return known.reduce((out, { pattern, screen }) => out.replace(pattern, () => {
    // The critic writes the labels too, so a label can itself be a path.
    const label = (screen.label || '').trim()
    return label && !known.some(k => label.search(k.pattern) >= 0)
      ? label
      : i18nT('designCritiquePage.screen_n', { n: fmtNumber(screen.step as number) })
  }), text)
}

// ── Markdown ────────────────────────────────────────────────────────────────

/** What ends an address, spaces or not: a text can put a quote, a dash or CJK
 *  punctuation right after it. */
const URL_STOP = '\\s<>`"“”‘’«»…—。，、；：！？（）「」『』【】《》'
/** An address, without the punctuation that ends the sentence around it. It stops
 *  at a character reference (`&amp;`), which is decoded even inside `<…>`, and at
 *  the `](` of a Markdown link. */
const URL_BODY = `(?:(?!&#?\\w+;|\\]\\()[^${URL_STOP}])*(?!&#?\\w+;|\\]\\()[^${URL_STOP}.,;:!?')\\]}*_~]`

/**
 * Text a Markdown escape does not protect, in two groups.
 *
 * 1. An `http` address. GitHub links a bare one from the source text, so a
 *    backslash written inside it, or right after it, becomes part of the address.
 * 2. What GitHub rewrites AFTER rendering, when the backslashes are gone: an
 *    account (`@media`), an issue (`#333`, `GH-12`, `a/b/issues/3`), a commit
 *    (`a/b@1a2b3c4`, a full hash), an emoji (`:hover:`) and math (`$a$`). `www.`
 *    and `ftp` addresses are here too: GitHub has no bracketed form for them. What
 *    directly follows a mention stays with it, because GitHub would read an `@`
 *    right after the code as a new one.
 */
const SPECIAL = new RegExp(
  '(https?://' + URL_BODY + ')|(' + [
    '(?:www\\.|ftp://)' + URL_BODY,
    '(?<![a-z0-9])@[a-z0-9][\\w/@#-]*',
    '(?<=\\w)@[0-9a-f]{7}[\\w/@#-]*',
    '#\\d[\\w/@#-]*',
    '\\bGH-\\d[\\w/@#-]*',
    '(?<![\\w.-])(?:github\\.com/)?[\\w.-]+/[\\w.-]+/(?:issues|pull|discussions)/\\d[\\w/@#-]*',
    '\\b[0-9a-f]{40}[\\w/@#-]*',
    // Not the `:https:` of `see:https://…`.
    ':(?!(?:https?|ftp)://)(?:(?=[\\d_+-]*[a-z])[\\w+-]+|[+-]1|100|1234):',
    // Only a `$` that has a closing one: two prices in a sentence are not math.
    '\\$(?=\\S)(?=[^$]+\\$(?!\\d))[^\\s`]*',
  ].join('|') + ')',
  'gi',
)

/**
 * The addresses GitHub does not leave as written, even inside `<…>`: it shortens
 * them (`#18`, `1a2b3c4`), links the issue to the page the file is pasted in, and
 * replaces pinned lines of a file with the code itself. One inside another GitHub
 * address counts too (`github.com/login?return_to=…`), but not inside any other.
 */
const REWRITTEN_ADDRESS = new RegExp(
  '^https://github\\.com/(?:.*https://github\\.com/)?[\\w.-]+/[\\w.-]+/' +
  '(?:(?:issues|pull|discussions)/\\d|commit/|compare/|security/advisories/|blob/[0-9a-f]{40}/)',
  'i',
)

const OPENER: Record<string, string> = { ')': '(', ']': '[', '}': '{' }

/**
 * Where the address in `line` from `start` to `end` really ends. `URL_BODY` drops
 * a closing bracket, which is right for `(see https://a.io)`, but one that the
 * address itself opened is part of it: `…/wiki/Fitts_(law)`.
 */
function withClosingBrackets(line: string, start: number, end: number): number {
  const open: string[] = []
  for (const c of line.slice(start, end)) {
    if ('([{'.includes(c)) open.push(c)
    else if (open.length && OPENER[c] === open[open.length - 1]) open.pop()
  }
  while (open.length && OPENER[line[end]] === open[open.length - 1]) { open.pop(); end++ }
  return end
}

const escapeMarkdown = (text: string): string =>
  text.replace(/[\\`*_[\]<~#]|&(?=#?\w+;)/g, '\\$&')

/**
 * Model text as one line of Markdown that renders as the same characters, with
 * each run of whitespace reduced to a space. A finding that quotes `<button>`
 * would otherwise lose it, and a line that starts with `#` would become a heading.
 */
function inline(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim()
  let out = '', code = '', at = 0
  // Adjacent code is one span: two spans side by side would join their backticks.
  const flush = () => { if (code) out += '`' + code + '`'; code = '' }
  const plain = (s: string) => { if (s) { flush(); out += escapeMarkdown(s) } }
  for (const m of line.matchAll(SPECIAL)) {
    const end = withClosingBrackets(line, m.index, m.index + m[0].length)
    const isLink = m[1] && !REWRITTEN_ADDRESS.test(line.slice(m.index, end))
    let start = m.index
    // A `$` right before code opens GitHub's other math form, so it goes inside.
    while (!isLink && start > at && line[start - 1] === '$') start--
    plain(line.slice(at, start))
    const found = line.slice(start, end)
    if (isLink) { flush(); out += '<' + found + '>' } else code += found
    at = end
  }
  plain(line.slice(at))
  flush()
  // List and quote markers count only where the line starts.
  return out.replace(/^[-+>]/, '\\$&').replace(/^(\d{1,9})([.)])(?= |$)/, '$1\\$2')
}

/** The report as Markdown, its findings grouped by severity, labelled in the UI language. */
export function reportMarkdown(report: Report, screens: Screen[]): string {
  const images = imagesOf(report, screens)
  const text = (s: string | undefined) => inline(withoutImagePaths(s || '', images))
  const list = (items: string[] | undefined) => (items || []).map(text).filter(Boolean)
  const bullets = (items: string[]) => items.map(i => '- ' + i).join('\n')

  const finding = (f: Finding): string[] => [
    '### ' + (text(f.title) || i18nT('findingRow.finding')),
    bullets(findingFields(f, screens, text).map(({ label, value }) => (label ? '**' + label + ':** ' : '') + value)),
  ]

  const keep = list(report.keep)
  const couldNotSee = list(report.couldNotSee)
  const findings = (report.findings || []).slice().sort(bySev)
  return [
    '# ' + i18nT('designCritiquePage.design_critique'),
    text(report.overallRead),
    text(report.health),
    ...(keep.length ? ['## ' + i18nT('designCritiquePage.what_s_working'), bullets(keep)] : []),
    ...Object.values(SEV).flatMap(sev => {
      const mine = findings.filter(f => sevOf(f.severity) === sev)
      return mine.length ? ['## ' + sev.label, ...mine.flatMap(finding)] : []
    }),
    ...(couldNotSee.length ? ['## ' + i18nT('designCritiquePage.couldn_t_see'), bullets(couldNotSee)] : []),
  ].filter(Boolean).join('\n\n') + '\n'
}

// ── JSON ────────────────────────────────────────────────────────────────────

/**
 * The report as JSON, built field by field. `normalizeReport` keeps keys it does
 * not know, so copying the object would put whatever the model added, paths
 * included, into the file.
 */
export function reportJson(report: Report, screens: Screen[]): string {
  const images = imagesOf(report, screens)
  const text = (s: string | undefined) => (typeof s === 'string' ? withoutImagePaths(s, images) : undefined)
  const list = (items: string[] | undefined) => (items || []).map(i => withoutImagePaths(i, images))
  const number = (n: unknown) => (typeof n === 'number' ? n : undefined)
  const severities = Object.keys(SEV) as SeverityKey[]

  const out: Report = {
    overallRead: text(report.overallRead),
    health: text(report.health),
    tally: Object.fromEntries(severities.map(k => [k, number(report.tally?.[k])])),
    screens: (report.screens || []).map(s => ({ step: number(s.step), label: text(s.label) })),
    findings: (report.findings || []).map(f => ({
      // An unknown severity is shown as cosmetic, so it is exported as that.
      severity: severities.find(k => SEV[k] === sevOf(f.severity)) as SeverityKey,
      title: withoutImagePaths(f.title, images),
      category: text(f.category),
      scope: f.scope === 'flow' || f.scope === 'screen' ? f.scope : undefined,
      steps: f.steps || [],
      location: text(f.location),
      evidence: text(f.evidence),
      fix: text(f.fix),
      rules: list(f.rules),
      box: f.box && typeof f.box.x === 'number' && typeof f.box.y === 'number'
        ? { x: f.box.x, y: f.box.y, w: number(f.box.w), h: number(f.box.h) }
        : null,
    })),
    keep: list(report.keep),
    couldNotSee: list(report.couldNotSee),
  }
  return JSON.stringify(out, null, 2) + '\n'
}

// ── the download ────────────────────────────────────────────────────────────

/** `design-critique-2026-12-16`: the day of the critique where the person is.
 *  `toISOString` would already name the next day on an evening in Brazil. */
export function exportFileName(ts: number): string {
  const d = new Date(ts)
  const two = (n: number) => String(n).padStart(2, '0')
  return 'design-critique-' + [d.getFullYear(), two(d.getMonth() + 1), two(d.getDate())].join('-')
}

/** Hand `text` to the browser as a file download. */
export function downloadText(name: string, mime: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: mime + ';charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  // Not at once: the browser may still be reading the url when click() returns.
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
