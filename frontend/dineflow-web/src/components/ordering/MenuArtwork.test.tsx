import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import cloche from '@/assets/cloche.webp'
import curry from '@/assets/demo-menu/chefs-tasting-curry.webp'
import soup from '@/assets/demo-menu/daily-soup.webp'
import tableCover from '@/assets/menu-table.webp'
import { DishArtwork, RestaurantCover } from './MenuArtwork'

afterEach(cleanup)

describe('Menu artwork', () => {
  it('identifies a shared sample placeholder but picks the artwork for the actual dish', () => {
    const url = 'https://images.example.test/seed-menu/garlic-bread.svg?v=2#dish'
    const { container, rerender } = render(<DishArtwork url={url} name="Daily Soup" />)
    const image = container.querySelector('img')
    expect(image).toHaveAttribute('src', soup)
    expect(image).toHaveAttribute('alt', '')
    rerender(<DishArtwork url={url} name="Chef's Tasting Curry" />)
    expect(image).toHaveAttribute('src', curry)
    rerender(<DishArtwork url={url} name="Weekly special" />)
    expect(image).toHaveAttribute('src', cloche)
  })

  it.each([
    '/uploads/garlic-bread.svg',
    '/seed-menu/garlic-bread.jpg',
    '/seed-menu/my-own-art.svg',
    'https://images.example.test/uploads/soup.webp?next=/seed-menu/garlic-bread.svg',
  ])('keeps the restaurant image %s even when the name matches a sample', (url) => {
    const { container } = render(<DishArtwork url={url} name="Daily Soup" />)
    expect(container.querySelector('img')).toHaveAttribute('src', url)
  })

  it('falls back on missing or broken images and shows the restaurant’s replacement', () => {
    const { container, rerender } = render(<DishArtwork url={null} name="Daily Soup" />)
    const image = container.querySelector('img')!
    expect(image).toHaveAttribute('src', cloche)
    rerender(<DishArtwork url="/uploads/old.webp" name="Daily Soup" />)
    fireEvent.error(image)
    expect(image).toHaveAttribute('src', cloche)
    rerender(<DishArtwork url="/uploads/new.webp" name="Daily Soup" />)
    expect(image).toHaveAttribute('src', '/uploads/new.webp')
  })

  it('uses the illustrated cover for a placeholder or a failed restaurant photo', () => {
    const { container, rerender } = render(<RestaurantCover url="/seed-menu/house-drink.svg" />)
    const image = container.querySelector('img')!
    expect(image).toHaveAttribute('src', tableCover)
    rerender(<RestaurantCover url="/uploads/restaurant.jpg" />)
    expect(image).toHaveAttribute('src', '/uploads/restaurant.jpg')
    fireEvent.error(image)
    expect(image).toHaveAttribute('src', tableCover)
    expect(image).not.toHaveClass('venue-photo')
  })
})
