/**
 * What is wrong with the cash figure a cashier has typed, or null when nothing is.
 *
 * <p>
 * The Confirm button greys itself out when the number will not do, and used to say nothing about
 * why. The field carried <code>aria-invalid</code> and no message, so a sighted cashier saw a dead
 * button and a red ring, and a cashier using a screen reader was told the field was invalid and
 * nothing else — with a customer waiting and a note in their hand.
 * </p>
 *
 * <p>
 * The wording matches what the server would have said if the button had been pressable
 * (<code>StaffFrontCounterController</code>: "Cash received must be at least 8.00."). It was
 * written, and correct, and unreachable, because the only way to see it was to make a request the
 * screen refused to send.
 * </p>
 *
 * <p>
 * The ceiling matters as much as the floor. Only "at least the bill" was ever checked, so A$5000
 * keyed against a A$24 order was accepted and the dialog offered A$4976 in change — a digit too
 * many is the ordinary slip, and the change is what leaves the drawer. The bound is on the change
 * rather than the tender, because A$100 for a A$5 coffee is ordinary and a flat cap cannot tell
 * the two apart. Kept in step with <code>CounterCashTenderPolicy</code> on the server, which
 * refuses the same figures; this is the half that stops the cashier before they hand it over.
 * </p>
 *
 * <p>
 * An empty field is not an error. Nothing has been typed yet, and telling somebody they are wrong
 * before they have started is how a form nags.
 * </p>
 */
/** Generous next to any single serving, and well under a digit slip on one. */
export const MAXIMUM_CHANGE_DUE = 500

/** The most an order may hand back, given what is owed on it. */
export function maximumChangeFor(amountDue: number): number {
  return Math.max(MAXIMUM_CHANGE_DUE, amountDue)
}

/** Validate the entire entry so typing 25e2 or pasting 25.095 cannot silently change the tender. */
export function parseCashReceived(value: string) {
  const entered = value.trim()
  if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(entered)) return null
  const amount = Number(entered)
  return Number.isSafeInteger(Math.round(amount * 100)) ? amount : null
}

export function getCashEntryNotice(
  cashReceived: string,
  amountDue: number,
  formatAmount: (amount: number) => string,
): string | null {
  if (amountDue <= 0) {
    return null
  }

  const entered = cashReceived.trim()
  if (entered.length === 0) {
    return null
  }

  const parsed = parseCashReceived(entered)
  if (parsed === null) {
    return 'Enter the cash amount as a number.'
  }

  if (parsed < amountDue) {
    return `Cash received must be at least ${formatAmount(amountDue)}.`
  }

  const maximumChange = maximumChangeFor(amountDue)
  if (Math.round(parsed * 100) - Math.round(amountDue * 100) > Math.round(maximumChange * 100)) {
    return `That would give back ${formatAmount(parsed - amountDue)} in change. `
      + `Check the amount — this order can give back at most ${formatAmount(maximumChange)}.`
  }

  return null
}
