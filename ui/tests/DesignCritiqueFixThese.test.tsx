import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { designCritiqueApi } from '../src/api'
import { HKEY, JOBKEY } from '../src/constants'
import { fixMessage } from '../src/fixMessage'
import type { CritiqueSource, Finding, HistoryEntry, Report, Screen } from '../src/types'
import { chatLaunches } from './stubs/app-sdk'

vi.mock('../src/api', () => ({
  designCritiqueApi: {
    openSlot: vi.fn(), getSlot: vi.fn(), send: vi.fn(), deleteSlot: vi.fn(), uploadFiles: vi.fn(),
    discover: vi.fn(), render: vi.fn(), pollDiscover: vi.fn(), pollRender: vi.fn(), method: vi.fn(),
  },
  fileUrl: (p: string) => '/api/file-raw?path=' + encodeURIComponent(p),
}))

const mockApi = designCritiqueApi as unknown as Record<keyof typeof designCritiqueApi, Mock>
const DesignCritiquePage = (await import('../src/DesignCritiquePage')).default

const SCREENS: Screen[] = [
  { step: 1, label: 'Cart', url: '/api/file-raw?path=%2Ftmp%2Fa.png' },
  { step: 2, label: 'Payment', url: '/api/file-raw?path=%2Ftmp%2Fb.png' },
]
const FLOW: Report = {
  overallRead: 'A flow that loses its way.',
  findings: [
    { severity: 'cosmetic', title: 'Loose icon', scope: 'screen', steps: [1] },
    { severity: 'major', title: 'No way back', scope: 'flow', steps: [1, 2] },
    { severity: 'minor', title: 'Faint note', scope: 'screen', steps: [2], evidence: 'Grey on grey.' },
    { severity: 'catastrophe', title: 'Not on screen', scope: 'screen', steps: [7] },
  ],
}
const SOURCE: CritiqueSource = { kind: 'local', value: '/work/shop' }
const entry = (over: Partial<HistoryEntry> = {}): HistoryEntry => ({
  id: 1, ts: 1, slotKey: 'slot-old', thumbUrl: '', read: 'A flow that loses its way.', screens: SCREENS, report: FLOW, source: SOURCE, ...over,
})

function openReport(...entries: HistoryEntry[]): void {
  localStorage.setItem(HKEY, JSON.stringify(entries.length ? entries : [entry()]))
  render(<DesignCritiquePage />)
  fireEvent.click(screen.getByText((entries[0] ?? entry()).read))
}

const box = (title: string) => screen.getByRole('checkbox', { name: 'Pick to fix: ' + title })
const selectAll = () => screen.getByRole('checkbox', { name: 'Select all' }) as HTMLInputElement
const ticked = () => screen.getAllByRole('checkbox', { name: /^Pick to fix/ }).filter(b => (b as HTMLInputElement).checked).map(b => b.getAttribute('aria-label')?.replace('Pick to fix: ', ''))
const fixBtn = () => screen.getByRole('button', { name: /^Fix these/ })
const history = (): HistoryEntry[] => JSON.parse(localStorage.getItem(HKEY) || '[]')

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
})

describe('picking findings', () => {
  it('starts with none picked and nothing to press', () => {
    openReport()
    expect(ticked()).toEqual([])
    expect(fixBtn()).toHaveAttribute('aria-disabled', 'true')
    expect(fixBtn()).toHaveTextContent(/^Fix these$/)
    expect(fixBtn()).toBeEnabled()
    expect(fixBtn()).toHaveAccessibleDescription('Pick findings to fix in a chat')
    expect(selectAll().checked || selectAll().indeterminate).toBe(false)
    fireEvent.click(fixBtn())
    expect(chatLaunches).toEqual([])
  })

  it('counts the ticks, and a second click takes one back', () => {
    openReport()
    fireEvent.click(box('Faint note'))
    fireEvent.click(box('No way back'))
    expect(fixBtn()).toHaveTextContent('Fix these (2)')
    expect(fixBtn()).toHaveAttribute('aria-disabled', 'false')
    expect(fixBtn()).toHaveAccessibleDescription(/Nothing is sent until you send it/)
    fireEvent.click(box('Faint note'))
    expect(ticked()).toEqual(['No way back'])
    expect(fixBtn()).toHaveTextContent('Fix these (1)')
  })

  it('does not open or close the finding, and the finding does not tick the box', () => {
    openReport()
    expect(screen.queryByText('Grey on grey.')).toBeNull()
    fireEvent.click(box('Faint note'))
    expect(screen.queryByText('Grey on grey.')).toBeNull()
    fireEvent.click(box('Faint note'))
    fireEvent.click(screen.getByText('Faint note'))
    expect(screen.getByText('Grey on grey.')).toBeInTheDocument()
    expect(ticked()).toEqual([])
  })

  it('has each checkbox beside the finding’s button, not inside it', () => {
    openReport()
    for (const b of screen.getAllByRole('checkbox')) expect(b.closest('[role="button"], button')).toBeNull()
  })

  it('selects all the findings that have a row, then clears them', () => {
    openReport()
    fireEvent.click(box('Loose icon'))
    expect([selectAll().checked, selectAll().indeterminate]).toEqual([false, true])
    fireEvent.click(selectAll())
    expect([selectAll().checked, selectAll().indeterminate]).toEqual([true, false])
    expect(ticked()).toEqual(['No way back', 'Loose icon', 'Faint note'])
    expect(fixBtn()).toHaveTextContent('Fix these (3)')
    fireEvent.click(selectAll())
    expect(ticked()).toEqual([])
    expect(fixBtn()).toHaveAttribute('aria-disabled', 'true')
  })

  it('forgets the picks when another critique is opened', () => {
    openReport(entry(), entry({ id: 2, slotKey: 'slot-2', read: 'The other one.', report: { ...FLOW, overallRead: 'The other one.' } }))
    fireEvent.click(box('No way back'))
    fireEvent.click(screen.getByTitle('Switch critique'))
    fireEvent.click(within(screen.getByRole('menu')).getByText('The other one.'))
    expect(screen.getByText('The other one.')).toBeInTheDocument()
    expect(ticked()).toEqual([])
  })

  it('is not offered for the example, nor for a report with no findings', () => {
    render(<DesignCritiquePage />)
    fireEvent.click(screen.getByText('See an example'))
    expect(screen.getByText('No way back until step 3')).toBeInTheDocument()
    expect(screen.queryAllByRole('checkbox')).toEqual([])
    cleanup()
    openReport(entry({ report: { overallRead: 'A flow that loses its way.', findings: [] } }))
    expect(screen.queryAllByRole('checkbox')).toEqual([])
  })
})

describe('Fix these', () => {
  it('leaves the picked findings as a draft in a new chat, once', () => {
    openReport()
    fireEvent.click(box('Loose icon'))
    fireEvent.click(box('No way back'))
    fireEvent.click(fixBtn())
    const picked = (FLOW.findings as Finding[]).slice(0, 2)
    expect(chatLaunches).toEqual([{ message: fixMessage(FLOW, SCREENS, picked, SOURCE), autoSend: false }])
    const text = chatLaunches[0].message as string
    expect(text).toContain('The code is at: /work/shop\n\n1. [Major] No way back')
    expect(text).toContain('2. [Cosmetic] Loose icon')
    expect(text).not.toContain('Faint note')
  })

  it('never sends a finding the page does not show', () => {
    openReport()
    fireEvent.click(selectAll())
    fireEvent.click(fixBtn())
    expect(chatLaunches[0].message).not.toContain('Not on screen')
  })

  it('works for a critique saved before the origin was kept', () => {
    openReport(entry({ source: undefined }))
    fireEvent.click(box('No way back'))
    fireEvent.click(fixBtn())
    expect(chatLaunches[0].message).toContain('ask me before you change anything.')
    expect(chatLaunches[0].message).not.toContain('The code is at')
  })
})

describe('the origin kept with a critique', () => {
  const POLL_MS = 2000
  const REPO = 'https://github.com/acme/shop'
  const DISCOVERY = { framework: 'React', screens: [{ id: 'cart', label: 'Cart', ref: 'src/Cart.tsx' }], flows: [] }
  const RENDERED = { screens: [{ step: 1, label: 'Cart', path: '/work/cart.png' }], couldNotSee: [] }
  const running = { running: true, messages: [] }
  const answer = (read: string) => ({
    running: false, messages: [{ role: 'assistant', content: JSON.stringify({ overallRead: read, findings: [{ severity: 'minor', title: 'Faint note' }] }) }],
  })
  const tick = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }

  beforeEach(() => {
    vi.useFakeTimers()
    let n = 0
    mockApi.openSlot.mockImplementation(async () => ({ key: 'slot-' + ++n }))
    mockApi.getSlot.mockResolvedValue(running)
    mockApi.send.mockResolvedValue(undefined)
    mockApi.deleteSlot.mockResolvedValue(undefined)
    mockApi.method.mockResolvedValue({ checklist: '' })
    mockApi.uploadFiles.mockResolvedValue({ paths: ['/tmp/shot.png'] })
    mockApi.render.mockResolvedValue(RENDERED)
    mockApi.pollRender.mockResolvedValue(RENDERED)
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  async function critique(typed: string, handle: string): Promise<void> {
    mockApi.discover.mockResolvedValue({ ...DISCOVERY, handle })
    fireEvent.change(screen.getByPlaceholderText(/Figma link · git repo/), { target: { value: typed } })
    fireEvent.click(screen.getByRole('button', { name: /^Critique (repo|local code|running app)$/ }))
    await tick()
    fireEvent.click(screen.getByRole('button', { name: /Critique this screen/ }))
    await tick()
  }

  it.each([
    ['a folder, with ~ opened up', '~/shop', 'local:/home/zoe/shop', { kind: 'local', value: '/home/zoe/shop' }],
    ['a repository, not its short-lived copy', REPO, 'a1b2c3', { kind: 'repo', value: REPO }],
    ['a running site', 'localhost:5173/cart', 'url:http://localhost:5173/cart', { kind: 'url', value: 'http://localhost:5173/cart' }],
  ])('is %s', async (_name, typed, handle, source) => {
    render(<DesignCritiquePage />)
    await critique(typed, handle)
    mockApi.getSlot.mockResolvedValue(answer('Done.'))
    await tick(POLL_MS)
    expect(history().map(e => e.source)).toEqual([source])
    fireEvent.click(box('Faint note'))
    fireEvent.click(fixBtn())
    expect(chatLaunches[0].message).toContain(source.value)
  })

  it('survives a reload while the critic is working', async () => {
    const { unmount } = render(<DesignCritiquePage />)
    await critique(REPO, 'a1b2c3')
    unmount()
    await tick(POLL_MS)
    mockApi.getSlot.mockResolvedValue(answer('Done.'))
    render(<DesignCritiquePage />)
    await tick(POLL_MS)
    expect(history().map(e => [e.read, e.source])).toEqual([['Done.', { kind: 'repo', value: REPO }]])
  })

  it('survives a reload while the screens are being rendered', async () => {
    localStorage.setItem(JOBKEY, JSON.stringify({
      'ref-1': { stage: 'rendering', slotKey: 'ref-1', kind: 'local', value: '~/shop', handle: 'local:/home/zoe/shop', ts: Date.now(), renderJob: 'r1', picked: ['cart'], scope: DISCOVERY },
    }))
    mockApi.getSlot.mockResolvedValue(answer('Done.'))
    render(<DesignCritiquePage />)
    await tick()
    await tick(POLL_MS)
    expect(history().map(e => e.source)).toEqual([{ kind: 'local', value: '/home/zoe/shop' }])
  })

  it('stays with its own critique when New starts one from screenshots', async () => {
    render(<DesignCritiquePage />)
    await critique(REPO, 'a1b2c3')
    fireEvent.click(screen.getByRole('button', { name: 'New' }))
    fireEvent.drop(screen.getByRole('button', { name: /Drop screenshots/ }), {
      dataTransfer: { files: [new File(['x'], 'a.png', { type: 'image/png' })], types: ['Files'] },
    })
    fireEvent.click(screen.getByRole('button', { name: /Critique this screen/ }))
    await tick()
    mockApi.getSlot.mockImplementation(async (key: string) => answer(key === 'slot-1' ? 'From the repo.' : 'From a picture.'))
    await tick(POLL_MS)
    const kept = Object.fromEntries(history().map(e => [e.read, e.source]))
    expect(kept).toEqual({ 'From the repo.': { kind: 'repo', value: REPO }, 'From a picture.': undefined })
  })
})
