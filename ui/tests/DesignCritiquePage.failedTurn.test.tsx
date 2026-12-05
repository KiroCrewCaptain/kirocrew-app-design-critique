// A critique turn the runner could not finish ends in an `error` row with no assistant
// row after it, and the slot stops running. The page has to say so when it reads that,
// not poll an answer that will never come until the 15 minute backstop.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'

import { designCritiqueApi } from '../src/api'
import { JOBKEY } from '../src/constants'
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

const POLL_MS = 2000

async function tick(ms = 0): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}

async function startCritique(): Promise<void> {
  render(<DesignCritiquePage />)
  const drop = screen.getByRole('button', { name: /Drop screenshots/ })
  const file = new File(['pixels'], 'cart.png', { type: 'image/png' })
  fireEvent.drop(drop, { dataTransfer: { files: [file], types: ['Files'] } })
  fireEvent.click(screen.getByRole('button', { name: /Critique this screen/ }))
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  vi.useFakeTimers()
  mockApi.openSlot.mockResolvedValue({ key: 'slot-1' })
  mockApi.send.mockResolvedValue(undefined)
  mockApi.deleteSlot.mockResolvedValue(undefined)
  mockApi.uploadFiles.mockResolvedValue({ paths: ['/srv/u/shot-1.png'] })
  mockApi.method.mockResolvedValue({ checklist: '' })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('a critique turn that ended in an error row', () => {
  it('reports the error, releases the slot and clears the job', async () => {
    mockApi.getSlot.mockResolvedValue({
      running: false,
      messages: [
        { role: 'user', content: 'critique this' },
        { role: 'error', content: 'The model provider is rate limiting this session.' },
      ],
    })
    await startCritique()
    await tick(POLL_MS)

    expect(screen.getByText('The model provider is rate limiting this session.')).toBeInTheDocument()
    expect(mockApi.deleteSlot).toHaveBeenCalledWith('slot-1')
    expect(localStorage.getItem(JOBKEY)).toBeNull()
  })

  it('also reads the row from its cls when it has no role', async () => {
    mockApi.getSlot.mockResolvedValue({
      running: false,
      messages: [{ type: 'msg msg-err', content: 'The turn timed out.' }],
    })
    await startCritique()
    await tick(POLL_MS)

    expect(screen.getByText('The turn timed out.')).toBeInTheDocument()
  })

  it('keeps waiting while the row only announces a queued retry', async () => {
    mockApi.getSlot.mockResolvedValue({
      running: false,
      messages: [{ role: 'error', content: 'Retrying after a transient error.', meta: { kind: 'transient_retry' } }],
    })
    await startCritique()
    await tick(POLL_MS)

    expect(mockApi.getSlot).toHaveBeenCalled()
    expect(screen.queryByText('Retrying after a transient error.')).toBeNull()
    expect(mockApi.deleteSlot).not.toHaveBeenCalled()
    expect(localStorage.getItem(JOBKEY)).not.toBeNull()
  })

  it('keeps waiting while the slot is still running', async () => {
    mockApi.getSlot.mockResolvedValue({
      running: true,
      messages: [{ role: 'error', content: 'The previous response was interrupted.' }],
    })
    await startCritique()
    await tick(POLL_MS)

    expect(mockApi.getSlot).toHaveBeenCalled()
    expect(screen.queryByText('The previous response was interrupted.')).toBeNull()
    expect(mockApi.deleteSlot).not.toHaveBeenCalled()
    expect(localStorage.getItem(JOBKEY)).not.toBeNull()
  })

  it('shows the error when the turn failed after a partial reply', async () => {
    mockApi.getSlot.mockResolvedValue({
      running: false,
      messages: [
        { role: 'user', content: 'critique this' },
        { role: 'assistant', content: '{"overallRead": "The cart' },
        { role: 'error', content: 'The turn timed out.' },
      ],
    })
    await startCritique()
    await tick(POLL_MS)

    expect(screen.getByText('The turn timed out.')).toBeInTheDocument()
    expect(screen.queryByText(t('designCritiquePage.the_critic_replied_but_not_in_a_readable_format'))).toBeNull()
    expect(mockApi.deleteSlot).toHaveBeenCalledWith('slot-1')
  })

  it('ends a run resumed after a reload when its turn failed', async () => {
    mockApi.getSlot.mockResolvedValue({
      running: false,
      messages: [{ role: 'error', content: 'The model provider is rate limiting this session.' }],
    })
    localStorage.setItem(JOBKEY, JSON.stringify({
      'slot-resume': { stage: 'analyzing', slotKey: 'slot-resume', screens: [], ts: Date.now() },
    }))
    render(<DesignCritiquePage />)
    await tick(POLL_MS)

    expect(screen.getByText('The model provider is rate limiting this session.')).toBeInTheDocument()
    expect(mockApi.deleteSlot).toHaveBeenCalledWith('slot-resume')
    expect(localStorage.getItem(JOBKEY)).toBeNull()
  })
})
