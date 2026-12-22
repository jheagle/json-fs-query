import { getSetting } from './config'

/**
 * The date it is at a moment, as `YYYY-MM-DD`, in the configured timezone (see configure), or else the machine's.
 * @param now
 */
export const today = (now: Date): string => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: getSetting('timezone', undefined),
    calendar: 'gregory',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(now)
  const part = (type: string): string => parts.find(found => found.type === type).value
  return `${part('year').padStart(4, '0')}-${part('month')}-${part('day')}`
}
