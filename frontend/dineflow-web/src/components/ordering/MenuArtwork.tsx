import { useState } from 'react'
import { resolvePublicAssetUrl } from '@/api/publicMenu'
import cloche from '@/assets/cloche.webp'
import tableCover from '@/assets/menu-table.webp'

// Only the built-in SVG placeholders have illustrated equivalents. Never replace a
// merchant's uploaded photo, even when its dish has the same name as a demo dish.
const sampleDishes = import.meta.glob<string>('../../assets/demo-menu/*.webp', {
  eager: true,
  query: '?url',
  import: 'default',
})

function isSeedImage(url: string) {
  const path = url.split(/[?#]/, 1)[0]
  const name = /\/seed-menu\/([a-z0-9-]+)\.svg$/i.exec(path)?.[1].toLowerCase()
  return !!name && (
    name === 'seasonal-dish' || name === 'house-drink' ||
    Boolean(sampleDishes[`../../assets/demo-menu/${name}.webp`])
  )
}

export function DishArtwork({ url, name, className }: {
  url: string | null
  name: string
  className?: string
}) {
  const [failed, setFailed] = useState<string | null>(null)
  const original = resolvePublicAssetUrl(url)
  const sample = original && isSeedImage(original)
  // Some demo venues reuse another dish's placeholder. Avoid displaying a
  // labelled image of a different dish next to the actual name.
  const src = sample
    ? sampleDishes[`../../assets/demo-menu/${name.trim().toLowerCase().replaceAll("'", '').replaceAll(' ', '-')}.webp`]
    : original

  return (
    <img
      src={src && failed !== src ? src : cloche}
      alt=""
      loading="lazy"
      decoding="async"
      onError={() => setFailed(src ?? null)}
      className={className}
    />
  )
}

export function RestaurantCover({ url }: { url: string | null }) {
  const [failed, setFailed] = useState<string | null>(null)
  const original = resolvePublicAssetUrl(url)
  const photo = original && failed !== original && !isSeedImage(original) ? original : null

  return (
    <img
      src={photo ?? tableCover}
      alt=""
      className={photo ? 'venue-cover venue-photo' : 'venue-cover'}
      fetchPriority="high"
      onError={photo ? () => setFailed(photo) : undefined}
    />
  )
}
