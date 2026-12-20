// Queues main->renderer navigation events (e.g., macOS Cmd+, or notification click on reopen)
// until the renderer completes bootstrap and has registered its `onEvent` listener.
import type { AppEvent } from '../shared/ipc'

export type NavigationEvent = Extract<AppEvent, { type: 'open-settings' | 'navigate' }>

export class PendingNavigationQueue {
  private ready = false
  private pending: NavigationEvent | null = null

  markWindowReset(): void {
    this.ready = false
  }

  enqueueOrDispatch(event: NavigationEvent, emit: (ev: AppEvent) => void): boolean {
    if (this.ready) {
      emit(event)
      return true
    }
    this.pending = event
    return false
  }

  markRendererReady(emit: (ev: AppEvent) => void): NavigationEvent | null {
    this.ready = true
    const queued = this.pending
    this.pending = null
    if (queued) {
      emit(queued)
    }
    return queued
  }

  peekPending(): NavigationEvent | null {
    return this.pending
  }
}
