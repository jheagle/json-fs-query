import { configure } from './config'
import { today } from './today'

afterEach(() => configure({ timezone: undefined }))

describe('today', () => {
  // 9 pm on June 2 in Toronto, already June 3 in UTC and Tokyo
  const evening = new Date('2024-06-03T01:00:00Z')

  test.each([['America/Toronto', '2024-06-02'], ['UTC', '2024-06-03'], ['Asia/Tokyo', '2024-06-03']])('in %s it is %s', (timezone, expected) => {
    configure({ timezone })
    expect(today(evening)).toBe(expected)
  })

  test('without a timezone, it is the machine\'s date', () => {
    const local = new Date(2024, 0, 5, 23, 30)
    expect(today(local)).toBe('2024-01-05')
  })

  test('a timezone that does not exist is refused, and the one set is kept', () => {
    configure({ timezone: 'America/Toronto' })
    expect(() => configure({ timezone: 'Toronto' })).toThrow('Unknown timezone "Toronto"')
    expect(today(evening)).toBe('2024-06-02')
  })
})
