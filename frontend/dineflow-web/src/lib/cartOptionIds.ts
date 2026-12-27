// Cart writes use one ID per unit of an extra. The line quantity is sent separately.
export function cartOptionIds(options: readonly { menuItemOptionId: string | null; quantity?: number }[]) {
  return options.flatMap(({ menuItemOptionId, quantity }) =>
    menuItemOptionId ? Array.from({ length: quantity ?? 1 }, () => menuItemOptionId) : [],
  )
}
