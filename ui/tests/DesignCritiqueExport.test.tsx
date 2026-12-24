/**
 * The Export menu of a finished critique.
 *
 * It sits beside New and History and follows the History menu's contract
 * (`DesignCritiqueChrome.i18n.test.tsx`). What a person gets is a file, so the
 * download is read back from the blob the page hands to the browser.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { HKEY, SAMPLE_REPORT, SAMPLE_SCREENS } from '../src/constants'
import { exportFileName, reportJson, reportMarkdown } from '../src/exportReport'
import { CATALOGS } from '../src/i18n'
import type { HistoryEntry, Report } from '../src/types'
import { i18next } from './i18nTestKit'

vi.mock('../src/api', () => ({
  designCritiqueApi: {
    openSlot: vi.fn(), getSlot: vi.fn(), send: vi.fn(), deleteSlot: vi.fn(), uploadFiles: vi.fn(),
    discover: vi.fn(), render: vi.fn(), pollDiscover: vi.fn(), pollRender: vi.fn(),
    method: vi.fn().mockResolvedValue({ skill: '', checklist: '' }),
  },
  fileUrl: (p: string) => '/api/file-raw?path=' + encodeURIComponent(p),
}))

const DesignCritiquePage = (await import('../src/DesignCritiquePage')).default

// Local components, not an epoch: the file is named after the person's own day,
// and a fixed instant is a different day depending on where the test runs.
const LATE = new Date(2026, 2, 4, 23, 59, 30).getTime()
const EARLY = new Date(2026, 2, 5, 0, 0, 30).getTime()

const report = (n: number): Report => ({
  overallRead: 'Critique number ' + n,
  screens: [{ step: 1, label: 'Cart', path: '/home/me/a.png' }],
  findings: [{ severity: 'minor', title: 'Finding ' + n, steps: [1], box: null }],
})
const entry = (id: number, ts: number): HistoryEntry => ({
  id, ts, slotKey: 'slot-' + id, thumbUrl: '', read: 'Critique number ' + id, report: report(id),
  screens: [{ step: 1, label: 'Cart', url: '/api/file-raw?path=%2Fhome%2Fme%2Fa.png' }],
})

/** Each file the page handed to the browser, in order. */
let files: Array<{ name: string; type: string; blob: Blob }>

beforeEach(() => {
  localStorage.clear()
  files = []
  let blob = new Blob()
  vi.spyOn(URL, 'createObjectURL').mockImplementation(b => { blob = b as Blob; return 'blob:export' })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    expect(this.href).toBe('blob:export')
    files.push({ name: this.download, type: blob.type, blob })
  })
})

/** jsdom's Blob has no `text()`. */
const textOf = (b: Blob): Promise<string> => new Promise(resolve => {
  const r = new FileReader()
  r.onload = () => resolve(String(r.result))
  r.readAsText(b)
})

const exportBtn = () => screen.getByRole('button', { name: 'Export' })
const historyBtn = () => screen.getByTitle('Switch critique')

function openReport(...entries: HistoryEntry[]): void {
  localStorage.setItem(HKEY, JSON.stringify(entries.length ? entries : [entry(1, LATE), entry(2, EARLY)]))
  render(<DesignCritiquePage />)
  fireEvent.click(screen.getByText('Critique number 1'))
}

function choose(item: string): void {
  fireEvent.click(exportBtn())
  fireEvent.click(screen.getByRole('menuitem', { name: item }))
}

describe('what is downloaded', () => {
  it('is the report on screen, as Markdown and as JSON', async () => {
    openReport()
    choose('Export full report (Markdown)')
    choose('Export full report (JSON)')
    expect(files.map(f => [f.name, f.type])).toEqual([
      ['design-critique-2026-03-04.md', 'text/markdown;charset=utf-8'],
      ['design-critique-2026-03-04.json', 'application/json;charset=utf-8'],
    ])
    const e = entry(1, LATE)
    const md = await textOf(files[0].blob)
    const json = await textOf(files[1].blob)
    expect(md).toBe(reportMarkdown(e.report as Report, e.screens))
    expect(md).toContain('### Finding 1')
    expect(JSON.parse(json).findings[0].title).toBe('Finding 1')
    expect(md + json).not.toMatch(/home(\/|%2F)me/i)
  })

  it('follows the critique picked from History, with the local day of that one', async () => {
    openReport()
    fireEvent.click(historyBtn())
    fireEvent.click(screen.getByText('Critique number 2'))
    choose('Export full report (Markdown)')
    expect(files[0].name).toBe('design-critique-2026-03-05.md')
    expect(await textOf(files[0].blob)).toContain('### Finding 2')
  })

  it('works for the example, which has no date of its own', async () => {
    render(<DesignCritiquePage />)
    fireEvent.click(screen.getByText('See an example'))
    const today = exportFileName(Date.now())
    choose('Export full report (JSON)')
    expect([today, exportFileName(Date.now())]).toContain(files[0].name.replace('.json', ''))
    expect(await textOf(files[0].blob)).toBe(reportJson(SAMPLE_REPORT, SAMPLE_SCREENS))
  })

  it('releases the file address, but not while the browser may still read it', () => {
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    openReport()
    vi.useFakeTimers()
    try {
      choose('Export full report (Markdown)')
      expect(revoke).not.toHaveBeenCalled()
      vi.runOnlyPendingTimers()
      expect(revoke).toHaveBeenCalledWith('blob:export')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('exporting with findings picked', () => {
  const picked = 'Export selected (1) as Markdown'
  const e = entry(1, LATE)
  e.report = {
    ...e.report, health: 'Promising', keep: ['Calm layout'], couldNotSee: ['Error states'],
    findings: [...(e.report?.findings ?? []), { severity: 'major', title: 'Second one', steps: [1], evidence: 'Seen in /home/me/a.png' }],
  }
  const items = () => screen.getAllByRole('menuitem').map(i => i.textContent)

  it('offers the selection first, and only while there is one', () => {
    openReport(e)
    fireEvent.click(exportBtn())
    expect(items()).toEqual(['Export full report (Markdown)', 'Export full report (JSON)'])
    fireEvent.click(exportBtn())
    fireEvent.click(screen.getByRole('checkbox', { name: /Second one/ }))
    fireEvent.click(exportBtn())
    expect(items()).toEqual([picked, 'Export full report (Markdown)', 'Export full report (JSON)'])
    expect(document.activeElement).toHaveTextContent(picked)
  })

  it('downloads the picked findings alone, under a name that says so', async () => {
    openReport(e)
    fireEvent.click(screen.getByRole('checkbox', { name: /Second one/ }))
    choose(picked)
    expect(files.map(f => [f.name, f.type])).toEqual([['design-critique-2026-03-04-selected.md', 'text/markdown;charset=utf-8']])
    expect(await textOf(files[0].blob)).toBe('# Design Critique\n\n## Major\n\n### Second one\n\n- **What I saw:** Seen in Cart\n')
  })

  it('keeps the full report full, whatever is picked', async () => {
    openReport(e)
    fireEvent.click(screen.getByRole('checkbox', { name: /Second one/ }))
    choose('Export full report (Markdown)')
    choose('Export full report (JSON)')
    expect(files.map(f => f.name)).toEqual(['design-critique-2026-03-04.md', 'design-critique-2026-03-04.json'])
    expect(await textOf(files[0].blob)).toBe(reportMarkdown(e.report as Report, e.screens))
    expect(JSON.parse(await textOf(files[1].blob)).findings).toHaveLength(2)
  })
})

describe('the Export button', () => {
  it('is there only while a report is on screen', () => {
    localStorage.setItem(HKEY, JSON.stringify([entry(1, LATE)]))
    render(<DesignCritiquePage />)
    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull()
    fireEvent.click(screen.getByText('Critique number 1'))
    expect(exportBtn()).toBeInTheDocument()
    fireEvent.click(screen.getByText('New'))
    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull()
  })

  it('sits between New and History', () => {
    openReport()
    const names = within(exportBtn().parentElement as HTMLElement).getAllByRole('button').map(b => b.textContent)
    expect(names).toEqual(['New', 'Export', 'History (2)'])
  })
})

describe('the Export menu', () => {
  it('reports its state and its popup, under its own name', () => {
    openReport()
    const btn = exportBtn()
    expect(btn).toHaveAttribute('aria-haspopup', 'menu')
    expect(btn).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(btn)
    expect(btn).toHaveAttribute('aria-expanded', 'true')
    const menu = screen.getByRole('menu', { name: 'Export this critique' })
    expect(menu.id).toBe(btn.getAttribute('aria-controls'))
    fireEvent.click(btn)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('starts on the first item, and the arrow keys and Tab stay inside', () => {
    openReport()
    fireEvent.click(exportBtn())
    const [md, json] = screen.getAllByRole('menuitem')
    expect(document.activeElement).toBe(md)
    fireEvent.keyDown(md, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(json)
    fireEvent.keyDown(json, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(md)
    fireEvent.keyDown(md, { key: 'End' })
    expect(document.activeElement).toBe(json)
    fireEvent.keyDown(json, { key: 'Tab' })
    expect(document.activeElement).toBe(md)
    fireEvent.keyDown(md, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(json)
  })

  it.each(['Enter', ' '])('downloads with the key "%s", closes and gives the focus back', key => {
    openReport()
    fireEvent.click(exportBtn())
    fireEvent.keyDown(document.activeElement as Element, { key })
    expect(files.map(f => f.name)).toEqual(['design-critique-2026-03-04.md'])
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(exportBtn())
  })

  it('closes on Escape with the focus back on its own button', () => {
    openReport()
    fireEvent.click(exportBtn())
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(exportBtn())
    expect(files).toEqual([])
  })

  it('closes on a pointer-down outside it, not on one inside', () => {
    openReport()
    fireEvent.click(exportBtn())
    fireEvent.pointerDown(screen.getAllByRole('menuitem')[1])
    expect(screen.getByRole('menu')).toBeInTheDocument()
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('is never open together with History', () => {
    openReport()
    // A click alone, as assistive technology sends it: no pointer-down closes the first menu.
    fireEvent.click(exportBtn())
    fireEvent.click(historyBtn())
    expect(screen.getAllByRole('menu')).toHaveLength(1)
    expect(screen.getByRole('menu', { name: 'Switch critique' })).toBeInTheDocument()
    expect(exportBtn()).toHaveAttribute('aria-expanded', 'false')
    // The keyboard follows the menu that is open.
    expect(document.activeElement).toBe(screen.getAllByRole('menuitem')[0])
    fireEvent.click(exportBtn())
    expect(screen.getByRole('menu', { name: 'Export this critique' })).toBeInTheDocument()
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Export full report (Markdown)' }))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(document.activeElement).toBe(exportBtn())
  })
})

describe('the Export strings', () => {
  it('are translated in every language', () => {
    const keys = ['export', 'export_this_critique', 'export_picked', 'export_markdown', 'export_json'].map(k => 'designCritiquePage.' + k)
    for (const locale of Object.keys(CATALOGS).filter(l => l !== 'en')) {
      for (const key of keys) {
        expect(i18next.getFixedT(locale)(key), `${locale} ${key}`).not.toBe(i18next.getFixedT('en')(key))
      }
    }
  })
})
