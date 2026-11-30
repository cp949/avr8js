// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import type { AVRClockEventCallback, CPU } from '../cpu/cpu';

export class TimerClock<ClockSelect extends number> {
  private lastCycle = 0;
  /**
   * 0 이상이면 이 사이클까지만 센다. 지난 시각의 카운터 값이 필요할 때 건다.
   * 그동안 `finishCount`는 분주 변경과 다음 이벤트 예약을 하지 않는다.
   */
  limit = -1;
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
  ) {}

  get currentDivider() {
    return this.divider;
  }

  requestDividerUpdate() {
    this.dividerUpdatePending = true;
    this.cpu.clearClockEvent(this.readCount());
    this.cpu.addClockEvent(this.readCount(), 0);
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
  }

  resetPrescaler() {
    this.lastCycle = this.cpu.cycles;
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
    if (this.limit >= 0) {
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
      this.cpu.addClockEvent(this.readCount(), this.lastCycle + divider - this.cpu.cycles);
    }
  }
}
