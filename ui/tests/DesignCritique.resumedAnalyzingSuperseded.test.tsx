// A critique the person left running (persisted by an earlier visit) is resumed
// by polling its chat slot. If the person has since pressed New and started
// another critique, the old run's failure must not take the screen back.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'

import { designCritiqueApi } from '../src/api'
import { HARD_CAP_MS, JOBKEY } from '../src/constants'
import { t } from '../src/i18n'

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

const POLL_MS = 1500
const OLD_ERROR = 'The model provider is rate limiting this session.'

async function tick(ms = 0): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}

type SlotRead = { running: boolean; messages: Array<Record<string, string>> }
let oldRun: SlotRead | Error

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  vi.useFakeTimers()
  oldRun = { running: true, messages: [] }
  mockApi.openSlot.mockResolvedValue({ key: 'slot-new' })
  mockApi.send.mockResolvedValue(undefined)
  mockApi.deleteSlot.mockResolvedValue(undefined)
  mockApi.uploadFiles.mockResolvedValue({ paths: ['/srv/u/shot-1.png'] })
  mockApi.method.mockResolvedValue({ checklist: '' })
  mockApi.getSlot.mockImplementation(async (key: string) => {
    if (key !== 'slot-old') return { running: true, messages: [] }
    if (oldRun instanceof Error) throw oldRun
    return oldRun
  })
  localStorage.setItem(JOBKEY, JSON.stringify({
    'slot-old': { stage: 'analyzing', slotKey: 'slot-old', screens: [], ts: Date.now() },
  }))
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

// The page resumes the old critique, the person presses New and starts another.
async function resumeThenStartAnother(): Promise<void> {
  render(<DesignCritiquePage />)
  await tick(0)
  fireEvent.click(screen.getByRole('button', { name: 'New' }))
  const drop = screen.getByRole('button', { name: /Drop screenshots/ })
  const file = new File(['pixels'], 'cart.png', { type: 'image/png' })
  fireEvent.drop(drop, { dataTransfer: { files: [file], types: ['Files'] } })
  fireEvent.click(screen.getByRole('button', { name: /Critique this screen/ }))
  await tick(0)
  expect(screen.getByText(t('waitingScreen.cancel_this_run'))).toBeInTheDocument()
}

// The same, but the newer critique's upload has not come back yet, so it has no
// slot of its own: the window before ask() claims the screen for it.
async function resumeThenStartAnotherStillUploading(): Promise<void> {
  mockApi.uploadFiles.mockImplementation(() => new Promise(() => {}))
  await resumeThenStartAnother()
  expect(mockApi.openSlot).not.toHaveBeenCalled()
}

describe('Design Critique: a resumed critique the person has since left', () => {
  it('does not replace the newer critique\'s waiting screen when the old run fails', async () => {
    await resumeThenStartAnother()

    oldRun = { running: false, messages: [{ role: 'error', content: OLD_ERROR }] }
    await tick(POLL_MS)

    // The newer run is still the one on screen.
    expect(screen.getByText(t('waitingScreen.cancel_this_run'))).toBeInTheDocument()
    expect(screen.queryByText(t('composer.title_ask'))).toBeNull()
  })

  it('reports the old run\'s failure in the rail, like a background run', async () => {
    await resumeThenStartAnother()

    oldRun = { running: false, messages: [{ role: 'error', content: OLD_ERROR }] }
    await tick(POLL_MS)

    expect(screen.getByText(OLD_ERROR)).toBeInTheDocument()
    expect(screen.getByText(t('designCritiquePage.that_critique_didn_t_finish'))).toBeInTheDocument()
  })

  it('does not replace the newer critique\'s waiting screen when the old run is lost', async () => {
    await resumeThenStartAnother()

    // The gateway forgot the slot: eight failed reads in a row end the run.
    oldRun = new Error('not found')
    await tick(POLL_MS * 9)

    expect(screen.getByText(t('waitingScreen.cancel_this_run'))).toBeInTheDocument()
    expect(screen.queryByText(t('composer.title_ask'))).toBeNull()
    expect(screen.getByText(t('designCritiquePage.that_run_is_no_longer_available_start_a_new_critique'))).toBeInTheDocument()
  })

  it('keeps the newer critique\'s screen when the old run fails before the newer upload is back', async () => {
    await resumeThenStartAnotherStillUploading()

    oldRun = { running: false, messages: [{ role: 'error', content: OLD_ERROR }] }
    await tick(POLL_MS)

    expect(screen.getByText(t('waitingScreen.cancel_this_run'))).toBeInTheDocument()
    expect(screen.queryByText(t('composer.title_ask'))).toBeNull()
    expect(screen.getByText(OLD_ERROR)).toBeInTheDocument()
  })

  it('keeps the old run resumable when New is pressed again before the newer upload is back', async () => {
    await resumeThenStartAnotherStillUploading()

    fireEvent.click(screen.getByRole('button', { name: 'New' }))

    expect(Object.keys(JSON.parse(localStorage.getItem(JOBKEY) || '{}'))).toContain('slot-old')
    expect(mockApi.deleteSlot).not.toHaveBeenCalledWith('slot-old')
  })

  it('leaves the old run alone when the newer critique is cancelled before its upload is back', async () => {
    await resumeThenStartAnotherStillUploading()

    fireEvent.click(screen.getByText(t('waitingScreen.cancel_this_run')))

    expect(Object.keys(JSON.parse(localStorage.getItem(JOBKEY) || '{}'))).toContain('slot-old')
    expect(mockApi.deleteSlot).not.toHaveBeenCalledWith('slot-old')
  })

  it('keeps the newer critique\'s screen when the old run finishes before the newer upload is back', async () => {
    await resumeThenStartAnotherStillUploading()

    oldRun = {
      running: false,
      messages: [{ role: 'assistant', content: '{"overallRead": "The old critique.", "findings": []}' }],
    }
    await tick(POLL_MS)

    expect(screen.getByText(t('waitingScreen.cancel_this_run'))).toBeInTheDocument()
    expect(screen.queryByText('The old critique.')).toBeNull()
    expect(mockApi.deleteSlot).toHaveBeenCalledWith('slot-old')
  })

  it('keeps the newer critique\'s waiting screen when the old run finishes (the guarded path)', async () => {
    await resumeThenStartAnother()

    oldRun = {
      running: false,
      messages: [{ role: 'assistant', content: '{"overallRead": "Clear.", "findings": []}' }],
    }
    await tick(POLL_MS)

    expect(screen.getByText(t('waitingScreen.cancel_this_run'))).toBeInTheDocument()
    expect(mockApi.deleteSlot).toHaveBeenCalledWith('slot-old')
  })

  it('still tells the person who stayed on the resumed run that it is kept running', async () => {
    render(<DesignCritiquePage />)
    await tick(0)

    await tick(HARD_CAP_MS + POLL_MS * 2)

    expect(screen.getByText(t('designCritiquePage.still_working_on_this_one_it_s_kept_running_come_2'))).toBeInTheDocument()
  })

  it('still shows the failure on the screen when the person stayed on the resumed run', async () => {
    render(<DesignCritiquePage />)
    await tick(0)

    oldRun = { running: false, messages: [{ role: 'error', content: OLD_ERROR }] }
    await tick(POLL_MS)

    expect(screen.getByText(OLD_ERROR)).toBeInTheDocument()
    expect(screen.getByText(t('composer.title_ask'))).toBeInTheDocument()
  })
})
