import * as React from 'react'

const subscribe = (onTick: () => void) => {
  const id = setInterval(onTick, 1000)
  return () => clearInterval(id)
}

/** The time in whole seconds, ticking every second while mounted. */
export const useNowSeconds = () => {
  return React.useSyncExternalStore(
    subscribe,
    () => Math.floor(Date.now() / 1000),
    () => 0,
  )
}

const MINUTE = 60_000

const minute = () => Math.floor(Date.now() / MINUTE) * MINUTE

/** The time rounded down to the minute, in milliseconds, ticking over each minute while mounted. */
export const useNowMinute = () => {
  return React.useSyncExternalStore(subscribe, minute, minute)
}
