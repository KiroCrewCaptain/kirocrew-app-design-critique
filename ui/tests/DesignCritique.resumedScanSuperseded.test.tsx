// A scan or render the person left running (persisted by an earlier visit) is
// resumed by polling its backend job. If the person has since pressed New, its
// result must not take the screen back.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'

import { designCritiqueApi } from '../src/api'
import { JOBKEY } from '../src/constants'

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
  discover: Mock
  render: Mock
  pollDiscover: Mock
  pollRender: Mock
  method: Mock
}

const DesignCritiquePage = (await import('../src/DesignCritiquePage')).default

const DISCOVERY = {
  framework: 'React + Vite',
  screens: [
    { id: 'cart', label: 'Cart', ref: 'src/routes/Cart.tsx' },
    { id: 'pay', label: 'Payment', ref: 'src/routes/Pay.tsx' },
  ],
  flows: [{ label: 'Checkout', basis: 'observed', screenIds: ['cart', 'pay'] }],
}

async function tick(ms = 0): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  vi.useFakeTimers()
  mockApi.openSlot.mockResolvedValue({ key: 'slot-1' })
  mockApi.send.mockResolvedValue(undefined)
  mockApi.deleteSlot.mockResolvedValue(undefined)
  mockApi.method.mockResolvedValue({ skill: '', checklist: '' })
  mockApi.getSlot.mockResolvedValue({ running: true, messages: [] })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function storeScanningJob(): void {
  localStorage.setItem(JOBKEY, JSON.stringify({
    'ref-1': {
      stage: 'scanning', slotKey: 'ref-1', kind: 'repo',
      value: 'https://github.com/acme/widgets', ts: Date.now(), discoverJob: 'djob-1',
    },
  }))
}

function storeRenderingJob(): void {
  localStorage.setItem(JOBKEY, JSON.stringify({
    'ref-2': {
      stage: 'rendering', slotKey: 'ref-2', kind: 'repo',
      value: 'https://github.com/acme/widgets', ts: Date.now(), renderJob: 'rjob-1',
      handle: 'clone-1', refBrief: '',
      scope: { framework: 'React', screens: [{ id: 'cart', label: 'Cart' }], flows: [] },
      picked: ['cart'],
    },
  }))
}

const RENDERED = { screens: [{ step: 1, label: 'Cart', path: '/work/cart.png' }], couldNotSee: [] }

describe('Design Critique: a resumed scan the person has since left', () => {
  it('does not open the picker over the screen after New', async () => {
    let finishScan: (info: unknown) => void = () => {}
    mockApi.pollDiscover.mockImplementation(
      () => new Promise((resolve) => { finishScan = resolve }),
    )
    storeScanningJob()

    render(<DesignCritiquePage />)
    expect(mockApi.pollDiscover).toHaveBeenCalledWith('djob-1')
    expect(screen.getByText('Looking for screens to audit')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'New' }))
    expect(screen.getByText('What should I critique?')).toBeInTheDocument()

    await act(async () => { finishScan({ ...DISCOVERY, handle: 'clone-1' }) })
    await tick()

    expect(screen.queryByText('What should I audit?')).toBeNull()
    expect(screen.getByText('What should I critique?')).toBeInTheDocument()
  })

  it('still opens the picker when the person stayed on the scan', async () => {
    mockApi.pollDiscover.mockResolvedValue({ ...DISCOVERY, handle: 'clone-1' })
    storeScanningJob()

    render(<DesignCritiquePage />)
    expect(mockApi.pollDiscover).toHaveBeenCalledWith('djob-1')
    await tick()

    expect(screen.getByText('What should I audit?')).toBeInTheDocument()
  })

  it('does not show a resumed render\'s failure over the screen after New', async () => {
    let failRender: (e: unknown) => void = () => {}
    mockApi.pollRender.mockImplementation(
      () => new Promise((_resolve, reject) => { failRender = reject }),
    )
    storeRenderingJob()

    render(<DesignCritiquePage />)
    expect(mockApi.pollRender).toHaveBeenCalledWith('rjob-1')
    fireEvent.click(screen.getByRole('button', { name: 'New' }))
    expect(screen.getByText('What should I critique?')).toBeInTheDocument()

    await act(async () => { failRender(new Error('render failed')) })
    await tick()

    expect(screen.queryByText('render failed')).toBeNull()
    expect(screen.getByText('What should I critique?')).toBeInTheDocument()
  })

  it('does not show a failed old scan\'s error over the screen after New', async () => {
    let failScan: (e: unknown) => void = () => {}
    mockApi.pollDiscover.mockImplementation(
      () => new Promise((_resolve, reject) => { failScan = reject }),
    )
    storeScanningJob()

    render(<DesignCritiquePage />)
    expect(mockApi.pollDiscover).toHaveBeenCalledWith('djob-1')
    fireEvent.click(screen.getByRole('button', { name: 'New' }))

    await act(async () => { failScan(new Error('clone failed')) })
    await tick()

    expect(screen.queryByText('clone failed')).toBeNull()
    expect(screen.getByText('What should I critique?')).toBeInTheDocument()
  })

  it('does not start a critique when a resumed render finishes after New', async () => {
    let finishRender: (out: unknown) => void = () => {}
    mockApi.pollRender.mockImplementation(
      () => new Promise((resolve) => { finishRender = resolve }),
    )
    storeRenderingJob()

    render(<DesignCritiquePage />)
    expect(mockApi.pollRender).toHaveBeenCalledWith('rjob-1')
    fireEvent.click(screen.getByRole('button', { name: 'New' }))

    await act(async () => { finishRender(RENDERED) })
    await tick()

    expect(mockApi.openSlot).not.toHaveBeenCalled()
    expect(screen.getByText('What should I critique?')).toBeInTheDocument()
  })

  it('keeps a resumed render in the background when New comes during the method fetch', async () => {
    // The render is done, but the page is still fetching the critique method
    // (uncached after a reload) when the person presses New.
    mockApi.pollRender.mockResolvedValue(RENDERED)
    let finishMethod: (m: unknown) => void = () => {}
    mockApi.method.mockImplementation(
      () => new Promise((resolve) => { finishMethod = resolve }),
    )
    storeRenderingJob()

    render(<DesignCritiquePage />)
    await tick()
    expect(mockApi.method).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'New' }))

    await act(async () => { finishMethod({ skill: '', checklist: '' }) })
    await tick()

    // The critique still runs, as a background run with its own pending row,
    // like runScoped's superseded render, not as the screen's foreground run.
    expect(mockApi.openSlot).toHaveBeenCalledTimes(1)
    expect(screen.getByTitle('A critique is still running — click to watch it'))
      .toBeInTheDocument()
    expect(screen.getByText('What should I critique?')).toBeInTheDocument()
  })
})
