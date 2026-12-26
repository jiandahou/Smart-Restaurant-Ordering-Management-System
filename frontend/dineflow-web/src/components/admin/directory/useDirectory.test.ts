import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useDirectoryRequest } from './useDirectory'

it('ignores a refresh from a save that finished after the directory changed scope', async () => {
  const previous = vi.fn(async () => 'previous')
  let finish!: (value: string) => void
  const current = vi.fn(() => new Promise<string>((resolve) => { finish = resolve }))
  const { result, rerender } = renderHook((read: () => Promise<string>) => useDirectoryRequest(read), {
    initialProps: previous,
  })
  await waitFor(() => expect(result.current.data).toBe('previous'))
  const oldRefresh = result.current.load

  rerender(current)
  await waitFor(() => expect(current).toHaveBeenCalledOnce())
  expect(result.current.data).toBeUndefined()
  await act(async () => { await oldRefresh() })
  expect(previous).toHaveBeenCalledOnce()
  await act(async () => finish('current'))
  expect(result.current.data).toBe('current')
  expect(result.current.busy).toBe(false)
})
