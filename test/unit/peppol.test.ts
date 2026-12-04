import { describe, expect, it } from 'vitest'
import { normalizeParticipantId, parseParticipantId } from '../../src'

describe('participant ids', () => {
  it.each([
    ['0245:2020123456', '0245:2020123456'],
    ['iso6523-actorid-upis::9915:2121818105', '9915:2121818105'],
    ['ISO6523-ACTORID-UPIS::0245:2020123456', '0245:2020123456'],
    ['  9915:1085995218\n', '9915:1085995218'],
  ])('normalizes %j', (input, expected) => {
    expect(normalizeParticipantId(input)).toBe(expected)
  })

  it('parses ids with the iso6523 prefix', () => {
    expect(parseParticipantId('iso6523-actorid-upis::9915:2121818105')).toEqual({
      scheme: '9915',
      value: '2121818105',
    })
  })
})
