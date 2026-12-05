import { describe, expect, it } from 'vitest'

import { t } from '../src/i18n'
import { failedTurn } from '../src/utils'

describe('failedTurn', () => {
  it('counts only the row the turn ended on', () => {
    expect(failedTurn([{ role: 'assistant', content: '{' }, { role: 'error', content: 'cut off' }])).toBe('cut off')
    // An interruption notice between a partial reply and its continuation is not a failure.
    expect(failedTurn([{ role: 'error', content: 'x' }, { role: 'assistant', content: '{' }])).toBe('')
  })

  it('names the failure when the row has no text', () => {
    expect(failedTurn([{ role: 'error', content: ' ' }])).toBe(t('designCritiquePage.something_went_wrong'))
  })

  it('ignores a queued retry, an empty slot and a missing list', () => {
    expect(failedTurn([{ role: 'error', content: 'again', kind: 'transient_retry' }])).toBe('')
    expect(failedTurn([])).toBe('')
    expect(failedTurn(undefined)).toBe('')
  })
})
