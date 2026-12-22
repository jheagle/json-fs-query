import { parseDate } from './parseDate'

describe('parseDate', () => {
  test.each(['2024-06-02', '2024-02-29', '0000-01-01', '9999-12-31'])('%s is a date', value => {
    expect(parseDate(value)).toBe(value)
  })

  test.each(['2024-02-30', '2023-02-29', '2024-13-01', '2024-00-10', '2024-6-2', '06/02/2024', '20240602', '2024-06-02T10:00:00Z', ' 2024-06-02', 'today', '', 20240602, null, undefined])('%s is not a date', value => {
    expect(parseDate(value)).toBe(undefined)
  })
})
