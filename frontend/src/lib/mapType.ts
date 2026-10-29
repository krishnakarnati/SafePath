import { readStorage, writeStorage } from './storage'

export type MapType = 'roadmap' | 'satellite'

const KEY = 'safepath.mapType'

export function storedMapType(): MapType {
  return readStorage(KEY) === 'satellite' ? 'satellite' : 'roadmap'
}

export function storeMapType(value: MapType): void {
  writeStorage(KEY, value)
}
