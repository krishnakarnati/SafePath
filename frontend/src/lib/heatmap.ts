import { readStorage, writeStorage } from './storage'

const KEY = 'safepath.lightingHeatmap'

/** Streetlights drawn as a density heatmap (default) or as plain pole dots with their lit areas. */
export function storedHeatmap(): boolean {
  return readStorage(KEY) !== 'off'
}

export function storeHeatmap(on: boolean): void {
  writeStorage(KEY, on ? 'on' : 'off')
}
