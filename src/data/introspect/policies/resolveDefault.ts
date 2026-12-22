import { fieldDefinition } from '../definitions/field'
import { today } from '../../utilities/today'

/**
 * The value a field's default stands for: a date field's `today` is the date and a timestamp field's `now` the moment,
 * when the row is written. Any other default is the value itself. They are kept in the definition as the texts 'today'
 * and 'now', which no date or timestamp could be; in a string field those are ordinary text.
 * @param field
 * @param now - The moment the statement runs, so that all its rows get the same one.
 */
export const resolveDefault = (field: fieldDefinition, now: Date): any => {
  if (field.type === 'date' && field.default === 'today') {
    return today(now)
  }
  if (field.type === 'timestamp' && field.default === 'now') {
    return now.toISOString()
  }
  return field.default
}
