import { copyFileSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/** Copy demo overlay files into an application, removing the template suffix. */
export function copyOverlay(from: string, to: string): void {
  mkdirSync(to, { recursive: true })
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = join(from, entry.name)
    const target = join(to, entry.name.replace(/\.stub$/, ''))
    if (entry.isDirectory()) copyOverlay(source, target)
    else copyFileSync(source, target)
  }
}
