import { useState } from 'react'
import { ArrowDown, ArrowUp, GripVertical } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { moveOrderedEntries } from './menuOrder'

type Entry = { id: string; name: string; displayOrder: number }

/** Drag and arrow moves both submit the complete order for one group. */
export function MenuReorderList({ entries, label, disabled, onReorder }: {
  entries: Entry[]
  label: string
  disabled: boolean
  onReorder: (ids: string[]) => void
}) {
  const [from, setFrom] = useState<string>()
  const [over, setOver] = useState<string>()
  const reset = () => { setFrom(undefined); setOver(undefined) }
  function move(source: string, target: string) {
    reset()
    if (disabled) return
    const result = moveOrderedEntries(entries, source, target)
    if (result !== entries) onReorder(result.map((entry) => entry.id))
  }

  return (
    <ol className="catalog-reorder" aria-label={label}>
      {entries.map((entry, index) => (
        <li
          key={entry.id} data-dragging={from === entry.id} data-drop={over === entry.id}
          onDragOver={(event) => {
            if (!from || disabled) return
            event.preventDefault()
            setOver(entry.id)
          }}
          onDrop={(event) => {
            event.preventDefault()
            if (from) move(from, entry.id)
          }}
        >
          <span
            className="catalog-grip" aria-hidden="true" draggable={!disabled && entries.length > 1}
            onDragStart={(event) => {
              event.dataTransfer.setData('text/plain', entry.id)
              event.dataTransfer.effectAllowed = 'move'
              setFrom(entry.id)
            }}
            onDragEnd={reset}
          ><GripVertical /></span>
          <span>{index + 1}</span>
          <strong>{entry.name}</strong>
          <Button
            size="icon" variant="outline" aria-label={`Move ${entry.name} up`}
            disabled={disabled || !index} onClick={() => move(entry.id, entries[index - 1].id)}
          ><ArrowUp /></Button>
          <Button
            size="icon" variant="outline" aria-label={`Move ${entry.name} down`}
            disabled={disabled || index === entries.length - 1} onClick={() => move(entry.id, entries[index + 1].id)}
          ><ArrowDown /></Button>
        </li>
      ))}
    </ol>
  )
}
