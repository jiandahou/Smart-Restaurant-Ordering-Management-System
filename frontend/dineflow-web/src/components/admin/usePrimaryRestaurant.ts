import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import type { Restaurant } from '@/api/auth'

// Dashboard preference only. It must never move the physical print station.
export function usePrimaryRestaurant(ownerId: string | undefined, restaurants: Restaurant[]) {
  const key = ownerId ? `dineflow.dashboard.primaryRestaurant.${ownerId}` : null
  const [choice, setChoice] = useState<{ key: string; id: string }>()
  const stored = useMemo(() => {
    try {
      return key ? localStorage.getItem(key) : null
    } catch {
      return null
    }
  }, [key])
  const preferredId = choice?.key === key ? choice.id : stored
  const availableRestaurants = useMemo(() => restaurants.filter((venue) => venue.isActive)
    .toSorted((first, second) => first.name.localeCompare(second.name)), [restaurants])
  const primaryRestaurant = availableRestaurants.find((venue) => venue.id === preferredId)
    ?? availableRestaurants[0] ?? null

  function choose(id: string) {
    if (!key || !availableRestaurants.some((venue) => venue.id === id)) return false
    setChoice({ key, id })
    try {
      localStorage.setItem(key, id)
      return true
    } catch {
      toast.warning('This browser could not save your restaurant choice. It only applies to this visit.')
      return false
    }
  }
  return { primaryRestaurant, availableRestaurants, preferredId, choose }
}
