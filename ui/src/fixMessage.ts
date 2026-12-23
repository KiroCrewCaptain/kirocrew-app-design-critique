import { sevOf } from './constants'
import { bySev, findingFields, imagesOf, withoutImagePaths } from './exportReport'
import { t as i18nT } from './i18n'
import type { CritiqueSource, Finding, Report, Screen } from './types'

// A line break in the critic's words could start what reads as another instruction.
const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim()

function whereItIs(source: CritiqueSource | undefined): string[] {
  if (source && source.kind !== 'url') return [i18nT('fixMessage.code_at', { where: source.value })]
  // A site's address shows the screens, not their code.
  return [
    ...(source ? [i18nT('fixMessage.screens_at', { where: source.value })] : []),
    i18nT('fixMessage.ask_where'),
  ]
}

export function fixMessage(
  report: Report, screens: Screen[], picked: Finding[], source?: CritiqueSource,
): string {
  const images = imagesOf(report, screens)
  const text = (s: string | undefined) => oneLine(withoutImagePaths(s || '', images))
  const findings = picked.slice().sort(bySev).map((f, i) => [
    (i + 1) + '. [' + sevOf(f.severity).label + '] ' + (text(f.title) || i18nT('findingRow.finding')),
    ...findingFields(f, screens, text).map(({ label, value }) => '   - ' + (label ? label + ': ' : '') + value),
  ].join('\n'))
  return [[i18nT('fixMessage.intro'), ...whereItIs(source)].join('\n'), ...findings].join('\n\n')
}
