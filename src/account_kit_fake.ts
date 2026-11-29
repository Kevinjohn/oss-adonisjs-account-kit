/** Restores the registered Account Kit service when the test scope exits. */
export class AccountKitFake implements Disposable {
  #restore: (() => void) | undefined

  constructor(restore: () => void) {
    this.#restore = restore
  }

  /**
   * Restore the original methods early. Subsequent calls have no effect.
   *
   * @example
   * ```ts
   * fake.restore()
   * ```
   */
  restore(): void {
    const restore = this.#restore
    this.#restore = undefined
    restore?.()
  }

  /**
   * Restores the service when a `using` binding leaves scope.
   *
   * @example
   * ```ts
   * fake[Symbol.dispose]()
   * ```
   */
  [Symbol.dispose](): void {
    this.restore()
  }
}
