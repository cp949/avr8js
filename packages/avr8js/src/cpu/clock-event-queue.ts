// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * CPU가 전달한 사이클과 클록 영역으로 이벤트를 관리한다.
 * 클록 정지 규칙은 docs/design/10-sleep.md에 있다.
 * 리셋 순서는 ADR-0005에 있다.
 */

import type { AVRClockEventCallback } from './cpu';

interface AVRClockEventEntry {
  /** 실행 큐에서는 절대 기한, 정지 목록에서는 남은 사이클 */
  cycles: number;

  /** 실행할 함수이자 취소할 때 비교하는 참조 */
  callback: AVRClockEventCallback;

  /** 이벤트를 멈출 수 있는 클록 영역의 비트 마스크 */
  domain: number;

  /** 실행 큐에서 이어지는 항목 */
  next: AVRClockEventEntry | null;
}

/** 실행 큐, 정지 목록, 재사용할 이벤트 노드를 소유한다. */
export class ClockEventQueue {
  private nextClockEvent: AVRClockEventEntry | null = null;
  // 배열 순서는 같은 사이클에 재개하는 이벤트의 실행 순서다.
  private readonly stoppedEvents: AVRClockEventEntry[] = [];
  private readonly clockEventPool: AVRClockEventEntry[] = [];

  get nextCycle() {
    return this.nextClockEvent?.cycles;
  }

  schedule(
    callback: AVRClockEventCallback,
    cycles: number,
    domain: number,
    now: number,
    stoppedDomains: number,
  ) {
    const delay = Math.max(1, cycles);
    const entry = this.acquireClockEvent(callback, now + delay, domain);
    if (domain & stoppedDomains) {
      entry.cycles = delay;
      this.stoppedEvents.unshift(entry);
    } else {
      this.insertClockEvent(entry);
    }
    return callback;
  }

  // 일반 예약의 최소 지연을 적용하지 않고, 기한이 된 이벤트보다 먼저 실행한다.
  scheduleImmediate(callback: AVRClockEventCallback, now: number, domain: number) {
    if (this.nextClockEvent?.callback === callback) {
      return;
    }
    const entry = this.acquireClockEvent(callback, now, domain);
    entry.next = this.nextClockEvent;
    this.nextClockEvent = entry;
  }

  // 재예약할 때 기존 이벤트의 클록 영역을 그대로 사용한다.
  cancel(callback: AVRClockEventCallback, stoppedDomains: number): number | null {
    const entry = this.removeClockEvent(callback, stoppedDomains);
    if (!entry) {
      return null;
    }
    const { domain } = entry;
    this.releaseClockEvent(entry);
    return domain;
  }

  runNextDue(now: number) {
    const entry = this.nextClockEvent;
    if (entry && entry.cycles <= now) {
      this.nextClockEvent = entry.next;
      entry.callback();
      this.releaseClockEvent(entry);
    }
  }

  // CPU는 리셋 때 멈춘 영역을 재개한 다음 실행 큐를 비운다.
  discardScheduled() {
    this.nextClockEvent = null;
  }

  // 이미 기한이 된 이벤트는 실행 큐에 남긴다.
  pauseDomains(stopping: number, previous: number, now: number) {
    const { stoppedEvents } = this;
    let before: AVRClockEventEntry | null = null;
    let entry = this.nextClockEvent;
    while (entry) {
      const next: AVRClockEventEntry | null = entry.next;
      if (entry.domain & stopping && !(entry.domain & previous) && entry.cycles > now) {
        if (before) {
          before.next = next;
        } else {
          this.nextClockEvent = next;
        }
        entry.cycles -= now;
        stoppedEvents.push(entry);
      } else {
        before = entry;
      }
      entry = next;
    }
  }

  resumeDomains(domains: number, now: number) {
    const { stoppedEvents } = this;
    // 같은 사이클에서는 나중에 넣은 이벤트가 앞서므로 뒤에서부터 넣어 순서를 지킨다.
    // 계속 멈추는 항목은 순서를 지켜 남긴다.
    let kept = stoppedEvents.length;
    for (let i = stoppedEvents.length - 1; i >= 0; i--) {
      const entry = stoppedEvents[i];
      if (entry.domain & domains) {
        stoppedEvents[--kept] = entry;
      } else {
        entry.cycles += now;
        this.insertClockEvent(entry);
      }
    }
    stoppedEvents.splice(0, kept);
  }

  private acquireClockEvent(callback: AVRClockEventCallback, cycles: number, domain: number) {
    const entry = this.clockEventPool.pop() ?? { cycles, callback, domain, next: null };
    entry.cycles = cycles;
    entry.callback = callback;
    entry.domain = domain;
    return entry;
  }

  private insertClockEvent(entry: AVRClockEventEntry) {
    const { cycles } = entry;
    let { nextClockEvent: clockEvent } = this;
    let lastItem = null;
    while (clockEvent && clockEvent.cycles < cycles) {
      lastItem = clockEvent;
      clockEvent = clockEvent.next;
    }
    if (lastItem) {
      lastItem.next = entry;
      entry.next = clockEvent;
    } else {
      this.nextClockEvent = entry;
      entry.next = clockEvent;
    }
  }

  private removeClockEvent(callback: AVRClockEventCallback, stoppedDomains: number) {
    let { nextClockEvent: clockEvent } = this;
    let lastItem = null;
    while (clockEvent) {
      if (clockEvent.callback === callback) {
        if (lastItem) {
          lastItem.next = clockEvent.next;
        } else {
          this.nextClockEvent = clockEvent.next;
        }
        return clockEvent;
      }
      lastItem = clockEvent;
      clockEvent = clockEvent.next;
    }
    // 최종 재개 게이트에서는 정지 마스크가 이미 비어 있고, 정지 항목은 아직 이동하기 전이다.
    return stoppedDomains ? this.removeStoppedEvent(callback) : null;
  }

  private removeStoppedEvent(callback: AVRClockEventCallback) {
    const { stoppedEvents } = this;
    for (let i = 0; i < stoppedEvents.length; i++) {
      const entry = stoppedEvents[i];
      if (entry.callback === callback) {
        stoppedEvents.splice(i, 1);
        return entry;
      }
    }
    return null;
  }

  private releaseClockEvent(entry: AVRClockEventEntry) {
    if (this.clockEventPool.length < 10) {
      this.clockEventPool.push(entry);
    }
  }
}
