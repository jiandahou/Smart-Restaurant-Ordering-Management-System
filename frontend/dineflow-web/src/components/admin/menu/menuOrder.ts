export function moveOrderedEntries<T extends { id: string; displayOrder: number }>(
  entries: T[],
  draggedEntryId: string,
  targetEntryId: string,
) {
  const orderedEntries = [...entries]
  const draggedIndex = orderedEntries.findIndex((entry) => entry.id === draggedEntryId)
  const targetIndex = orderedEntries.findIndex((entry) => entry.id === targetEntryId)

  if (draggedIndex < 0 || targetIndex < 0 || draggedIndex === targetIndex) {
    return entries
  }

  const [draggedEntry] = orderedEntries.splice(draggedIndex, 1)
  orderedEntries.splice(targetIndex, 0, draggedEntry)

  return orderedEntries.map((entry, index) => ({
    ...entry,
    displayOrder: (index + 1) * 10,
  }))
}

export function getNextDisplayOrder(items: Array<{ displayOrder: number }>) {
  return Math.min(10_000, items.reduce((highest, item) => Math.max(highest, item.displayOrder), 0) + 10)
}

export function byDisplayOrder<T extends { displayOrder: number; name: string }>(first: T, second: T) {
  return first.displayOrder - second.displayOrder || first.name.localeCompare(second.name)
}
