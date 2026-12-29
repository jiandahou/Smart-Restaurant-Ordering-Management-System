import { describe, expect, it } from 'vitest'
import { paymentOptionsLabel } from './paymentOptionsLabel'

describe('payment options shown on the menu and restaurant profile', () => {
  it.each([
    ['PayAtCounterAllowed', false, 'Pay at counter only'],
    ['PayAtCounterAllowed', true, 'Online or counter'],
    ['PrepayRequired', false, 'Online payment unavailable'],
    ['PrepayRequired', true, 'Online payment required'],
  ] as const)('shows %s with online payments enabled = %s', (paymentPolicy, onlinePaymentsEnabled, expected) => {
    expect(paymentOptionsLabel({ paymentPolicy, onlinePaymentsEnabled })).toBe(expected)
  })
})
