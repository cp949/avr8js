// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import type { AVRClockEventCallback, ClockDomain, ClockGate, CPU } from '../cpu/cpu';

/**
 * 타이머의 분주 클록이다. `AVRTimer`와 `ATtinyTimer1`이 만든다.
 *
 * @internal
 */
export class TimerClock<ClockSelect extends number> implements ClockGate {
  private lastCycle = 0;
  /**
   * 0 이상이면 이 사이클까지만 센다. 지난 시각의 카운터 값이 필요할 때 건다.
   * 그동안 `finishCount`는 분주 변경과 다음 이벤트 예약을 하지 않는다.
   */
  limit = -1;
  /** 클록 영역이 멈췄으면 true다. 그동안 `limit`은 멈춘 사이클이다. */
  stopped = false;
  private divider = 0;
  private dividerUpdatePending = false;

  constructor(
    private cpu: CPU,
    private readCount: () => AVRClockEventCallback,
    private readClockSelect: () => ClockSelect,
    private readDividers: () => Readonly<Partial<Record<ClockSelect, number>>>,
    private onDividerChange: (
      selection: ClockSelect,
      divider: number,
      previousDivider: number,
    ) => void,
    readonly domain: ClockDomain,
  ) {
    cpu.addClockGate(this);
  }

  stop() {
    this.stopped = true;
    this.limit = this.cpu.cycles;
  }

  resume() {
    this.lastCycle += this.cpu.cycles - this.limit;
    this.stopped = false;
    this.limit = -1;
  }

  get currentDivider() {
    return this.divider;
  }

  requestDividerUpdate() {
    this.dividerUpdatePending = true;
    this.cpu.clearClockEvent(this.readCount());
    this.cpu.addDomainClockEvent(this.readCount(), 0, this.domain);
  }

  expediteCount() {
    this.cpu.updateClockEvent(this.readCount(), 0);
  }

  /** 예약한 카운트 이벤트를 지우고 생성 직후 상태로 되돌린다. */
  reset() {
    this.cpu.clearClockEvent(this.readCount());
    this.divider = 0;
    this.lastCycle = 0;
    this.dividerUpdatePending = false;
    this.stopped = false;
    this.limit = -1;
  }

  resetPrescaler() {
    // 멈춘 동안의 리셋은 멈춘 사이클에 한 것이다. 재개가 그 뒤로 민다.
    this.lastCycle = this.stopped ? this.limit : this.cpu.cycles;
  }

  consumeElapsedTicks(external = false) {
    const { divider, lastCycle, limit } = this;
    const elapsed = (limit < 0 ? this.cpu.cycles : limit) - lastCycle;
    if (!external && !(divider && elapsed >= divider)) {
      return 0;
    }

    const ticks = external ? 1 : Math.floor(elapsed / divider);
    this.lastCycle += ticks * divider;
    return ticks;
  }

  finishCount(reschedule: boolean, previousDivider: number) {
    // 멈추는 사이클에 기한이 된 카운트 이벤트(`reschedule`)만 다음 이벤트를 예약한다.
    // 그 이벤트를 실행하는 동안의 cpu.cycles는 멈춘 사이클이다.
    if (this.limit >= 0 && !(this.stopped && reschedule)) {
      return;
    }
    if (this.dividerUpdatePending) {
      const selection = this.readClockSelect();
      const divider = this.readDividers()[selection] ?? 0;
      this.lastCycle = divider ? this.cpu.cycles : 0;
      this.dividerUpdatePending = false;
      this.divider = divider;
      this.onDividerChange(selection, divider, previousDivider);
      this.scheduleNext(divider);
    } else if (reschedule) {
      this.scheduleNext(previousDivider);
    }
  }

  private scheduleNext(divider: number) {
    if (divider) {
      const delay = this.lastCycle + divider - this.cpu.cycles;
      this.cpu.addDomainClockEvent(this.readCount(), delay, this.domain);
    }
  }
}
