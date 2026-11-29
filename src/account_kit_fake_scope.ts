import type { AccountKitFake } from './types_testing.ts'

/** Restores the registered Account Kit service when the test scope exits. */
export class AccountKitFakeScope implements AccountKitFake {
  #restore: (() => void) | undefined

  constructor(restore: () => void) {
    this.#restore = restore
  }

  restore(): void {
    const restore = this.#restore
    this.#restore = undefined
    restore?.()
  }

  [Symbol.dispose](): void {
    this.restore()
  }
}
