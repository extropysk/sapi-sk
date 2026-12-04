import { describe, expect, it } from 'vitest'
import { errorFromResponse } from '../../src/errors'

describe('errorFromResponse', () => {
  it('falls back to the spec status mapping without an envelope', () => {
    const e = errorFromResponse(503, '<html>down</html>', new Headers({ 'Retry-After': '2' }))
    expect(e).toMatchObject({
      status: 503,
      category: 'TEMPORARY',
      code: 'HTTP_503',
      retryable: true,
      retryAfter: 2,
    })
  })

  it('trusts the envelope retryable flag over the status', () => {
    const e = errorFromResponse(
      422,
      {
        error: {
          category: 'PROCESSING',
          code: 'SAPI-PROC-005',
          message: 'unverified',
          retryable: false,
          correlation_id: 'c',
        },
      },
      new Headers(),
    )
    expect(e).toMatchObject({ category: 'PROCESSING', code: 'SAPI-PROC-005', retryable: false })
  })
})
