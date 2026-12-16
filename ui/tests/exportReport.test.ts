/**
 * The report as a file.
 *
 * Everything in a finding is model text about a screen that may be someone
 * else's, so the Markdown is rendered here and read back: what a person sees has
 * to be the characters the critic wrote. `allowDangerousHtml` is on because
 * micromark escapes HTML by itself otherwise, and a missing escape would pass.
 * What GitHub does after rendering (mentions, issues, emoji, math) micromark does
 * not know, so those are read from the generated text.
 */
import { describe, expect, it } from 'vitest'
import { micromark } from 'micromark'
import { SAMPLE_REPORT, SAMPLE_SCREENS } from '../src/constants'
import { reportJson, reportMarkdown, stepList } from '../src/exportReport'
import { mdImageDest } from '../src/fileTokens'
import { normalizeReport } from '../src/utils'
import type { Finding, Report, Screen } from '../src/types'
import { stubLocale } from './stubs/app-sdk'

const PATHS = ['/home/zoe/.kiro/crew/uploads/a (1).png', '/home/zoe/.kiro/crew/uploads/b.png']
const screensAt = (paths: string[], labels = ['Cart', 'Payment']): Screen[] =>
  paths.map((p, i) => ({ step: i + 1, label: labels[i], url: '/api/file-raw?path=' + encodeURIComponent(p) }))
const ONE = screensAt(PATHS.slice(0, 1))
const TWO = screensAt(PATHS)

const finding = (over: Partial<Finding> = {}): Finding => ({ severity: 'minor', title: 'T', ...over })
/** A model reply, taken through the same normalisation the page applies. */
const report = (over: Record<string, unknown>): Report => normalizeReport(over as Report) as Report

function rendered(markdown: string): HTMLElement {
  const el = document.createElement('div')
  el.innerHTML = micromark(markdown, { allowDangerousHtml: true })
  return el
}

/** The generated Markdown for `text` as the report's overall read, and nothing else. */
const source = (text: string) => reportMarkdown({ overallRead: text }, ONE).split('\n\n')[1].trim()

describe('reportMarkdown', () => {
  it('writes the sample flow from the overall read to what could not be seen', () => {
    const md = reportMarkdown(SAMPLE_REPORT, SAMPLE_SCREENS)
    expect(md.match(/^#{1,2} .*$/gm)).toEqual([
      '# Design Critique', '## What’s working', '## Major', '## Minor', '## Cosmetic', '## Couldn’t see',
    ])
    expect(md.indexOf('The checkout gets the job done')).toBeLessThan(md.indexOf('## What’s working'))
    expect(md).toContain('\n\nPromising, needs work\n\n')
    expect(md).toContain([
      '### No way back until step 3',
      '',
      '- steps 1, 2',
      '- **Where:** Steps 1 and 2',
      '- **What I saw:** Payment is the first screen with a Back button; before that the only exit is the browser.',
      '- **Suggestion:** You might add a consistent Back on every step after the first.',
      '- **Based on:** Nielsen: user control & freedom',
    ].join('\n'))
    expect(md).toContain('### Required fields aren’t marked\n\n- Step 2 · Shipping\n- **Where:** Address form labels')
  })

  it('names no step for a single screen', () => {
    const md = reportMarkdown({ findings: [finding({ steps: [1] }), finding({ scope: 'flow', steps: [1, 2] })] }, ONE)
    expect(md).not.toMatch(/step/i)
  })

  it('leaves out every section and line with nothing in it', () => {
    expect(reportMarkdown(report({ overallRead: 'Solid.' }), ONE)).toBe('# Design Critique\n\nSolid.\n')
    expect(reportMarkdown(report({ findings: [finding({ location: ' ', evidence: '', rules: [] })], keep: [' '] }), ONE))
      .toBe('# Design Critique\n\n## Minor\n\n### T\n')
  })

  it('names a finding with no title, defaults to step 1, and does not reorder the report', () => {
    const findings = [finding({ title: 'b' }), finding({ title: '', severity: 'major', rules: ['r1', 'r2'] })]
    expect(reportMarkdown({ findings }, TWO)).toBe([
      '# Design Critique', '## Major', '### Finding', '- Step 1 · Cart\n- **Based on:** r1; r2', '## Minor', '### b', '- Step 1 · Cart\n',
    ].join('\n\n'))
    expect(findings.map(f => f.title)).toEqual(['b', ''])
  })

  it('orders the severities, and files an unknown one under cosmetic', () => {
    const md = reportMarkdown(report({
      findings: ['cosmetic', 'blocker', 'constructor', 'minor', 'catastrophe', 'major'].map(severity => ({ severity, title: 'is ' + severity })),
    }), ONE)
    expect(md.match(/^#{2,3} .*$/gm)).toEqual([
      '## Catastrophe', '### is catastrophe', '## Major', '### is major', '## Minor', '### is minor',
      '## Cosmetic', '### is cosmetic', '### is blocker', '### is constructor',
    ])
  })

  it('lists the exact steps of a flow finding, in order and once each', () => {
    expect(stepList(finding({ steps: [4, 1] }))).toBe('1, 4')
    expect(stepList(finding({ steps: [2, 2] }))).toBe('2')
    const line = (f: Partial<Finding>) => reportMarkdown({ findings: [finding(f)] }, TWO).split('### T\n')[1].trim()
    expect(line({ steps: [4, 1] })).toBe('- steps 1, 4')
    expect(line({ steps: [2, 2] })).toBe('- steps 2')
    expect(line({ scope: 'flow', steps: [] })).toBe('')
    expect(line({ scope: 'screen', steps: [2] })).toBe('- Step 2 · Payment')
    // A step the flow does not have: the finding is kept, with no screen to name.
    expect(line({ scope: 'screen', steps: [7] })).toBe('')
  })

  it('calls only an accessibility fix a fix', () => {
    const label = (category: string) => reportMarkdown({ findings: [finding({ category, fix: 'x' })] }, ONE)
    expect(label('Accessibility')).toContain('- **Fix:** x')
    expect(label('Hierarchy')).toContain('- **Suggestion:** x')
  })

  it('labels the file in the UI language and leaves the findings as written', () => {
    stubLocale('de')
    const md = reportMarkdown(SAMPLE_REPORT, SAMPLE_SCREENS)
    expect(md).toContain('- Schritte 1, 2\n')
    expect(md).not.toMatch(/\*\*(Where|What I saw|Suggestion|Based on):/)
    expect(md).toContain('### No way back until step 3')
  })
})

describe('model text in the Markdown', () => {
  const HOSTILE = [
    'The <button> and </b> <!-- gone --> <img src=x onerror=alert(1)>',
    '*bold* _em_ **strong** `code` ``two`` \\ \\* ~~gone~~ ~x~',
    '![shot](https://example.com/x.png) and [a link](https://example.com)',
    '&amp; &lt;b&gt; &#35; AT&T',
    '# heading', '- item', '+ item', '* item', '> quote', '1. one', '2) two', '--- rule', '1.4.3 contrast',
    '[x] done', '[^1] note', 'a | b', 'ends with \\',
    '@media (min-width: 600px) uses #333, not #fff; see GH-12 and a/b#3',
    '@one@two #1#2 :smile::tada: `@media` (@x) _@y_',
    '$a$ and $x_1 + y$ cost $130 and $5',
    'https://example.com/a_b*c*?x=1&y=2, then https://example.com/`x`</b> and (https://example.com/~me/_x_).',
    'https://example.com/a@github www.example.com/a_b</b> *www.example.com*',
    'logo@2x.png a_b@example.com 10:30:45 a:hover:b',
    'https://example.com/?a=1&#35;b&amp;c ftp://example.com/a_b@me',
  ]

  it.each(HOSTILE)('renders as the same characters: %s', text => {
    const el = rendered(reportMarkdown(report({
      overallRead: text, keep: [text], findings: [finding({ title: text, location: text, rules: [text] })], couldNotSee: [text],
    }), ONE))
    expect(el.querySelector('p')!.textContent).toBe(text)
    expect(el.querySelector('h3')!.textContent).toBe(text)
    expect([...el.querySelectorAll('li')].map(li => li.textContent)).toEqual([
      text, 'Where: ' + text, 'Based on: ' + text, text,
    ])
    expect(el.querySelector('button, img, b, em, del, blockquote, ol, hr, li li, li h1')).toBeNull()
  })

  it('puts a field with line breaks on one line', () => {
    const md = reportMarkdown({ findings: [finding({ evidence: 'Opção A\n# Opção B\r\n\t- C' })] }, ONE)
    expect(md).toContain('- **What I saw:** Opção A \\# Opção B - C\n')
    expect(rendered(md).querySelectorAll('h1')).toHaveLength(1)
  })

  it('keeps accounts, issues, emoji and math inside code, where GitHub leaves them alone', () => {
    expect(source('@media and #333')).toBe('`@media` and `#333`')
    expect(source('see GH-12, a/b#3')).toBe('see `GH-12`, a/b`#3`')
    // Side by side: one span, and no `@` left directly after it.
    expect(source('@one@two#4')).toBe('`@one@two#4`')
    expect(source(':a:@b')).toBe('`:a:@b`')
    expect(source('$a$ or $x + y$')).toBe('`$a$` or `$x` + y$')
    // Rendered by GitHub's own API: these three are still rewritten without this.
    expect(source('$a$https://example.com')).toBe('`$a$https://example.com`')
    expect(source('$a$gh-1')).toBe('`$a$gh-1`')
    expect(source('ftp://example.com/@me')).toBe('`ftp://example.com/@me`')
    expect(source('www.example.com/a_b :100: :+1:')).toBe('`www.example.com/a_b` `:100:` `:+1:`')
    expect(source('a/b@b25a53b@c, me@example.com')).toBe('a/b`@b25a53b@c`, me@example.com')
    expect(source('https://example.com/?a=1&#35;b')).toBe('<https://example.com/?a=1>&`#35`;b')
    // Two rules share a line, so a pair across them counts too.
    expect(reportMarkdown({ findings: [finding({ rules: ['Use $x', 'not y$ here'] })] }, ONE)).toContain('Use `$x;` not y$ here')
  })

  it('leaves prices, times and e-mail addresses as prose', () => {
    expect(source('$130 and $5, or $5-$10')).toBe('$130 and $5, or $5-$10')
    expect(source('10:30:45 for me@example.com')).toBe('10:30:45 for me@example.com')
  })

  it('brackets an address, so no escape can end up inside it', () => {
    expect(source('https://example.com/a_b</b>')).toBe('<https://example.com/a_b>\\</b>')
    expect(source('See https://example.com.')).toBe('See <https://example.com>.')
  })
})

describe('long input', () => {
  it.each(['/', '\\', ':a', 'a', '%2f', '@', '$', 'https://'])('stays fast for a long run of %s', unit => {
    const text = (unit === ':a' ? ':' : '') + (unit === ':a' ? 'a' : unit).repeat(30_000)
    const began = performance.now()
    reportMarkdown({ overallRead: text }, ONE)
    reportJson({ overallRead: text }, ONE)
    // Quadratic matching took seconds here; a linear one takes milliseconds.
    expect(performance.now() - began).toBeLessThan(1500)
  })
})

describe('image paths', () => {
  const WIN = ['C:\\Users\\Zoe B\\uploads\\a.png', 'C:\\Users\\Zoe B\\uploads\\b.png']

  it('leaves no path of a critiqued image in either file', () => {
    const rep = report({
      overallRead: 'Seen in ' + PATHS[0] + '.',
      screens: PATHS.map(path => ({ label: path, path, source: path })),
      findings: [{
        severity: 'minor', title: PATHS[1], category: PATHS[1], location: PATHS[1], evidence: 'file://' + PATHS[1],
        fix: PATHS[0].replace(' ', '%20'), rules: [PATHS[0]], steps: [1], box: { x: 0, y: 0, w: PATHS[0], file: PATHS[0] }, image: PATHS[0],
      }],
      keep: [PATHS[0]], couldNotSee: ['Behind ' + PATHS[1]], tally: { minor: PATHS[0], major: 1, file: PATHS[0] }, files: PATHS,
    })
    const md = reportMarkdown(rep, TWO)
    const json = reportJson(rep, TWO)
    for (const out of [md, json]) expect(out).not.toMatch(/zoe|uploads|\.png|file:/i)
    expect(md).toContain('Seen in Cart.')
    expect(md).toContain('- Behind Payment')
  })

  it('finds a Windows path with either slash', () => {
    const text = [WIN[0], WIN[0].replace(/\\/g, '/'), WIN[0].replace(/\\/g, '\\\\'), 'file:///' + WIN[0].replace(/\\/g, '/').replace(' ', '%20'), WIN[0].toLowerCase()].join(' | ')
    expect(JSON.parse(reportJson({ overallRead: text }, screensAt(WIN))).overallRead).toBe('Cart | Cart | Cart | Cart | Cart')
  })

  it('finds a path the way the prompt or a Markdown writer spells it', () => {
    const read = (path: string, text: string) => JSON.parse(reportJson({ overallRead: text }, screensAt([path]))).overallRead
    for (const path of ['/home/zoé/50% (a)_b.png', '/home/zoé/a<b>.png', 'C:\\Users\\Zoé B\\50%_a.png', '\\\\srv\\zoé\\a b.png']) {
      const slashed = path.replace(/\\/g, '/')
      const spellings = {
        prompt: mdImageDest(path).replace(/^<|>$/g, ''),
        escaped: slashed.replace(/[_()]/g, '\\$&'),
        wrapped: path.replace(' ', '\r\n'),
        address: 'file://' + encodeURI(slashed),
        component: encodeURIComponent(path),
        accents: path.normalize('NFD'),
      }
      for (const [how, text] of Object.entries(spellings)) expect(read(path, 'See ' + text + '.'), how + ' ' + path).toBe('See Cart.')
    }
    expect(read('/Users/zoe/at 2.12\u202fPM.png', '/Users/zoe/at 2.12 PM.png')).toBe('Cart')
  })

  it('never uses a label that is another screen\'s path', () => {
    const screens = screensAt(PATHS, [PATHS[1], PATHS[0]])
    expect(JSON.parse(reportJson({ overallRead: PATHS.join(' then ') }, screens)).overallRead).toBe('Screen 1 then Screen 2')
  })

  it('numbers an unnamed reported screen by its own place', () => {
    const at = (s: object) => JSON.parse(reportJson(report({ overallRead: '/srv/c.png', screens: [{ path: '/srv/c.png', ...s }] }), TWO)).overallRead
    expect(at({})).toBe('Screen 1')
    expect(at({ step: 7 })).toBe('Screen 7')
  })

  it('uses a reported path only when it is one', () => {
    const rep = report({
      overallRead: 'The screen at /srv/shots/c.png, the/screen.',
      screens: [{ label: 'Cart', path: '' }, { label: 'Pay', path: 'screen' }, { label: 'Done', path: '/' }, { label: 'End', path: '/srv/shots/c.png' }],
    })
    expect(JSON.parse(reportJson(rep, [])).overallRead).toBe('The screen at End, the/screen.')
  })

  it('names a screen by number when its label is the path', () => {
    const screens = screensAt(PATHS, [PATHS[0], 'Payment'])
    const md = reportMarkdown({ overallRead: PATHS[0], findings: [finding({ steps: [1] })] }, screens)
    expect(md).toContain('\n\nScreen 1\n\n')
    expect(md).toContain('- Step 1 · Screen 1\n')
  })

  it('does not let one path cut a longer one short', () => {
    const screens = screensAt(['/tmp/a.png', '/tmp/a.png.png'])
    expect(source('x')).toBe('x')
    expect(reportMarkdown({ overallRead: '/tmp/a.png.png' }, screens)).toContain('\n\nPayment\n')
  })
})

describe('reportJson', () => {
  it('holds the known fields of the report and nothing else', () => {
    const rep = report({
      ...SAMPLE_REPORT, extra: 1,
      screens: [{ step: 1, label: 'Cart', path: PATHS[0], note: 'x' }],
      findings: [{ severity: 'blocker', title: 'T', scope: 'page', steps: [1], box: { x: 0.1, y: 0.2, w: 0.3, h: 0.4, z: 1 }, extra: 1 }],
    })
    expect(JSON.parse(reportJson(rep, ONE))).toEqual({
      overallRead: SAMPLE_REPORT.overallRead,
      health: SAMPLE_REPORT.health,
      tally: SAMPLE_REPORT.tally,
      screens: [{ step: 1, label: 'Cart' }],
      findings: [{ severity: 'cosmetic', title: 'T', steps: [1], rules: [], box: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 } }],
      keep: SAMPLE_REPORT.keep,
      couldNotSee: SAMPLE_REPORT.couldNotSee,
    })
  })

  it('carries the sample findings unchanged, in their own order', () => {
    expect(JSON.parse(reportJson(SAMPLE_REPORT, SAMPLE_SCREENS)).findings).toEqual(SAMPLE_REPORT.findings)
  })

  it('is valid for a report with only an overall read', () => {
    expect(JSON.parse(reportJson(report({ overallRead: 'Solid.' }), ONE))).toEqual({
      overallRead: 'Solid.', tally: {}, screens: [], findings: [], keep: [], couldNotSee: [],
    })
  })
})
