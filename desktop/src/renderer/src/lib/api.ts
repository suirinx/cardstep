import type { CardStepApi } from '@shared/ipc'

export function getApi(): CardStepApi {
  if (typeof window === 'undefined' || !window.cardstep) {
    throw new Error('CardStep preload API (window.cardstep) is unavailable')
  }
  return window.cardstep
}
