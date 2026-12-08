/**
 * `start()`, and once more if it hasn't answered within `ms`: the first answer
 * wins. For gateway calls whose time varies widely, like speech and
 * transcription. A failure before `ms` throws straight away; when both fail,
 * the first one's error is thrown.
 */
export const hedged = <T>(start: () => Promise<T>, ms: number) =>
  new Promise<T>((resolve, reject) => {
    const first = start()
    let second: Promise<T> | undefined
    const timer = setTimeout(() => {
      second = start()
      second.then(resolve, () => first.catch(reject))
    }, ms)
    first.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        if (second) second.then(resolve, () => reject(error))
        else reject(error)
      },
    )
  })
