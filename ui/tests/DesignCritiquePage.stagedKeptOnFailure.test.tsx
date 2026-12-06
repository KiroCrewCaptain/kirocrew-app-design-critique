// Screenshots staged for a critique are the person's work: their files and their
// ORDER (a flow's steps). A critique that fails to start or to finish must leave
// them in the composer with the error, the way a pasted link stays in its field,
// so a retry is one click and not a re-pick of every file.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'

import { designCritiqueApi } from '../src/api'
import { HARD_CAP_MS } from '../src/constants'

vi.mock('../src/api', () => ({
  designCritiqueApi: {
    openSlot: vi.fn(),
    getSlot: vi.fn(),
    send: vi.fn(),
    deleteSlot: vi.fn(),
    uploadFiles: vi.fn(),
    discover: vi.fn(),
    render: vi.fn(),
    pollDiscover: vi.fn(),
    pollRender: vi.fn(),
    method: vi.fn(),
  },
  fileUrl: (p: string) => '/api/file-raw?path=' + encodeURIComponent(p),
}))

const mockApi = designCritiqueApi as unknown as {
  openSlot: Mock
  getSlot: Mock
  send: Mock
  deleteSlot: Mock
  uploadFiles: Mock
  method: Mock
}

const DesignCritiquePage = (await import('../src/DesignCritiquePage')).default

// One pass of the page's report poll (it waits 1500 ms between reads), as in
// DesignCritiquePage.failedTurn.test.tsx.
const POLL_MS = 2000

async function tick(ms = 0): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}

/** The flow a person stages, in the order they chose. */
const FLOW = ['cart.png', 'pay.png']
const removeLabel = (name: string) => 'Remove ' + name
const FLOW_STAGED = FLOW.map(removeLabel)

function stage(names: string[]): void {
  const drop = screen.getByRole('button', { name: /Drop screenshots/ })
  const files = names.map((n) => new File(['pixels'], n, { type: 'image/png' }))
  fireEvent.drop(drop, { dataTransfer: { files, types: ['Files'] } })
}

/** Stage the flow and press Start. */
async function startTwoScreens(): Promise<void> {
  render(<DesignCritiquePage />)
  stage(FLOW)
  fireEvent.click(screen.getByRole('button', { name: /Critique this flow/ }))
  await tick()
}

function stagedNames(): string[] {
  return screen.queryAllByLabelText(/^Remove .+\.png$/).map((el) => el.getAttribute('aria-label') ?? '')
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  vi.useFakeTimers()
  mockApi.openSlot.mockResolvedValue({ key: 'slot-1' })
  mockApi.send.mockResolvedValue(undefined)
  mockApi.deleteSlot.mockResolvedValue(undefined)
  mockApi.uploadFiles.mockResolvedValue({ paths: ['/srv/u/cart.png', '/srv/u/pay.png'] })
  mockApi.method.mockResolvedValue({ checklist: '' })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('screenshots staged for a critique when the critique fails', () => {
  it('keeps them, in order, when the upload fails', async () => {
    mockApi.uploadFiles.mockRejectedValue(new Error('The upload was too large.'))
    await startTwoScreens()

    expect(screen.getByText('The upload was too large.')).toBeInTheDocument()
    expect(stagedNames()).toEqual(FLOW_STAGED)
  })

  it('keeps them when the critique turn ends in an error', async () => {
    mockApi.getSlot.mockResolvedValue({
      running: false,
      messages: [
        { role: 'user', content: 'critique this' },
        { role: 'error', content: 'The model provider is rate limiting this session.' },
      ],
    })
    await startTwoScreens()
    await tick(POLL_MS)

    expect(screen.getByText('The model provider is rate limiting this session.')).toBeInTheDocument()
    expect(stagedNames()).toEqual(FLOW_STAGED)
  })

  it('still clears the kept screens on + New', async () => {
    mockApi.uploadFiles.mockRejectedValue(new Error('The upload was too large.'))
    await startTwoScreens()
    expect(stagedNames()).toEqual(FLOW_STAGED)

    fireEvent.click(screen.getByTitle(/Start a new critique/))
    expect(stagedNames()).toEqual([])
  })

  it('brings them back when the run is cancelled during analysis', async () => {
    mockApi.getSlot.mockResolvedValue({ running: true, messages: [{ role: 'user', content: 'critique this' }] })
    await startTwoScreens()
    await tick()
    fireEvent.click(screen.getByTitle(/Stop this run and discard it/))
    expect(stagedNames()).toEqual(FLOW_STAGED)
  })

  it('keeps a pasted link the same way (the sibling this mirrors)', async () => {
    ;(designCritiqueApi as unknown as { discover: Mock }).discover.mockRejectedValue(new Error('Could not reach that site.'))
    render(<DesignCritiquePage />)
    const link = screen.getByLabelText(/link/i) as HTMLInputElement
    fireEvent.change(link, { target: { value: 'https://example.com/cart' } })
    fireEvent.click(screen.getByTitle(/Start the critique/))
    await tick()
    expect((screen.getByLabelText(/link/i) as HTMLInputElement).value).toBe('https://example.com/cart')
  })

  it('leaves the composer empty after a successful run when the report offers Send screenshots', async () => {
    const report = {
      overallRead: 'Clear flow.',
      couldNotSee: ['The payment step did not render.'],
      findings: [{ severity: 'minor', title: 'Spacing', box: null }],
    }
    mockApi.getSlot.mockResolvedValue({
      running: false,
      messages: [
        { role: 'user', content: 'critique this' },
        { role: 'assistant', content: JSON.stringify(report) },
      ],
    })
    await startTwoScreens()
    await tick(POLL_MS)
    await tick()
    fireEvent.click(screen.getByRole('button', { name: /Send screenshots/ }))
    await tick()
    expect(stagedNames()).toEqual([])
  })

  it('does not offer the screens again while a timed-out run keeps going', async () => {
    mockApi.getSlot.mockResolvedValue({ running: true, messages: [{ role: 'user', content: 'critique this' }] })
    await startTwoScreens()
    await tick(HARD_CAP_MS + POLL_MS)

    expect(screen.getByText(/Still working on this one/)).toBeInTheDocument()
    expect(stagedNames()).toEqual([])
  })

  // `couldNotSee` is what makes the report offer Send screenshots.
  it('keeps screens staged after + New when the backgrounded run finishes on screen', async () => {
    const report = { overallRead: 'Clear flow.', couldNotSee: ['The payment step did not render.'], findings: [] }
    const done = { running: false, messages: [{ role: 'user', content: 'critique this' }, { role: 'assistant', content: JSON.stringify(report) }] }
    mockApi.getSlot.mockResolvedValue({ running: true, messages: [{ role: 'user', content: 'critique this' }] })
    await startTwoScreens()

    // Background the first run, stage the next flow, then go back to watch the first.
    fireEvent.click(screen.getByTitle(/Start a new critique/))
    const next = ['home.png']
    stage(next)
    fireEvent.click(screen.getByTitle(/A critique is still running/))
    mockApi.getSlot.mockResolvedValue(done)
    await tick(POLL_MS)
    await tick()

    fireEvent.click(screen.getByRole('button', { name: /Send screenshots/ }))
    await tick()
    expect(stagedNames()).toEqual(next.map(removeLabel))
  })

  it('does not bring them back once the critique has produced a report', async () => {
    const report = {
      overallRead: 'Clear flow.',
      findings: [{ severity: 'minor', title: 'Spacing', box: null }],
    }
    mockApi.getSlot.mockResolvedValue({
      running: false,
      messages: [
        { role: 'user', content: 'critique this' },
        { role: 'assistant', content: JSON.stringify(report) },
      ],
    })
    await startTwoScreens()
    await tick(POLL_MS)
    await tick()
    expect(screen.getAllByText('Clear flow.').length).toBeGreaterThan(0)
    expect(stagedNames()).toEqual([])

    fireEvent.click(screen.getByTitle(/Start a new critique/))
    expect(stagedNames()).toEqual([])
  })
})
