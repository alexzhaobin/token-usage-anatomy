import { describe, expect, test } from 'claude-code/testing'

import { parseRequest, settingsScript } from '../hooks/request'

describe('parseRequest', () => {
  test('each setting asked for, with its own time', () => {
    expect(parseRequest('{"keepWarm":{"value":2,"at":1700000000000},"autoHandoff":{"value":true,"at":1700000000500}}\n')).toEqual({
      keepWarm: { value: 2, at: 1_700_000_000_000 },
      autoHandoff: { value: true, at: 1_700_000_000_500 },
    })
    expect(parseRequest('{"autoHandoff":{"value":false,"at":7}}')).toEqual({ autoHandoff: { value: false, at: 7 } })
  })

  test('what it does not understand is left out, and a broken file asks for nothing', () => {
    expect(parseRequest('{"keepWarm":{"value":"2","at":7},"autoHandoff":{"value":true}}')).toEqual({})
    expect(parseRequest('{"keepWarm":{"value":-1,"at":7},"autoHandoff":{"value":1,"at":7},"other":true}')).toEqual({})
    expect(parseRequest('{"keepWarm":2,"autoHandoff":true}')).toEqual({})
    expect(parseRequest('{"keepWarm":{"value":2,"at":0}}')).toEqual({})
    expect(parseRequest('{not json')).toEqual({})
    expect(parseRequest('null')).toEqual({})
    expect(parseRequest('')).toEqual({})
  })
})

describe('settingsScript', () => {
  test('the two settings as they stand, as a script the page loads', () => {
    expect(settingsScript({ keepWarm: 2, autoHandoff: false })).toBe('window.TUA_SETTINGS = JSON.parse("{\\"keepWarm\\":2,\\"autoHandoff\\":false}");\n')
  })
})
