import 'react'

declare module 'react' {
  function cache<T extends (...args: never[]) => unknown>(fn: T): T
}
