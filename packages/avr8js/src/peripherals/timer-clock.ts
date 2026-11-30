// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import type { AVRClockEventCallback, CPU } from '../cpu/cpu';

export class TimerClock<ClockSelect extends number> {
  private lastCycle = 0;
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
    const { divider, lastCycle } = this;
    const elapsed = this.cpu.cycles - lastCycle;
    if (!external && !(divider && elapsed >= divider)) {
      return 0;
    }

    const ticks = external ? 1 : Math.floor(elapsed / divider);
    this.lastCycle += ticks * divider;
    return ticks;
  }

  finishCount(reschedule: boolean, previousDivider: number) {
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
