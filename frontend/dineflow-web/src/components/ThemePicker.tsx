import { Check, Monitor, Moon, Sun } from 'lucide-react'
import { useTheme } from 'next-themes'
import { useState } from 'react'
import { Button } from './ui/button'
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover'

const modes = [
  { id: 'system', label: 'System', icon: Monitor },
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'dark', label: 'Dark', icon: Moon },
]

export function ThemePicker() {
  const { theme, setTheme } = useTheme()
  const [open, setOpen] = useState(false)
  const { icon: Icon, label } = modes.find((mode) => mode.id === theme) ?? modes[0]

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={`Appearance, ${label} theme`}
          title="Appearance"
        >
          <Icon />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-44 gap-1 p-1.5" aria-label="Appearance">
        {modes.map(({ id, label, icon: ModeIcon }) => (
          <Button
            key={id}
            type="button"
            variant={theme === id ? 'secondary' : 'ghost'}
            aria-pressed={theme === id}
            className="w-full justify-start"
            onClick={() => {
              setTheme(id)
              setOpen(false)
            }}
          >
            <ModeIcon /> {label}
            {theme === id && <Check className="ml-auto" />}
          </Button>
        ))}
      </PopoverContent>
    </Popover>
  )
}
