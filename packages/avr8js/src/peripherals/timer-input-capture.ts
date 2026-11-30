// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * 16비트 타이머의 입력 캡처 앞단이다(ATmega328P 데이터시트 16.6).
 * 소스 레벨의 변화를 에지 검출기에 닿는 사이클까지 대기시키고, 그 시각 순서대로 타이머에 넘긴다.
 * 상태와 호출 순서는 docs/design/07-input-capture.md에 있다.
 */

import type { ClockDomain, ClockGate, CPU } from '../cpu/cpu';

/**
 * 소스 레벨이 바뀐 사이클부터 TCNTn을 ICRn에 복사하는 사이클까지의 지연이다.
 * 에뮬레이터 정책: 입력 캡처는 T1 핀과 같은 방식으로 표본을 뜨고(16.6.1) 그 지연은 2.5~3.5 클럭이다(17.3).
 * 데이터시트에 정확한 값이 없어 3으로 정한 추정값이다.
 */
export const CAPTURE_SYNC_CYCLES = 3;

/** 노이즈 캔슬러가 요구하는 같은 표본의 수이자 더해지는 지연(16.6.2). 표본은 시스템 클럭마다 뜬다. */
const NOISE_CANCELER_CYCLES = 4;

/**
 * 아날로그 비교기가 입력 캡처 소스를 알리는 인터페이스다. `AVRTimer`가 구현한다.
 * 호출 시점의 `cpu.cycles`를 변화 시각으로 쓰고, 캡처의 지연은 타이머가 더한다.
 */
export interface InputCaptureAnalogSink {
  /** ACSR.ACIC가 바뀔 때 부른다. `aco`는 그 순간의 비교기 출력이다. */
  setAnalogCaptureSource(enabled: boolean, aco: boolean): void;

  /** ACO가 바뀔 때 부른다. ACIC가 꺼져 있어도 불러도 된다. */
  analogComparatorOutputChanged(aco: boolean): void;
}

/** 캡처 유닛이 타이머에 요청하는 동작 */
export interface InputCaptureTimer {
  /** 카운터를 `cycle` 시점까지 진행한다. */
  advanceTo(cycle: number): void;

  /** 에지 검출기가 `level`로 바뀌는 에지를 봤다. 카운터는 그 시점까지 진행한 상태다. */
  edgeDetected(level: boolean): void;

  /** 노이즈 캔슬러(ICNCn)가 켜져 있는지 돌려준다. */
  noiseCancelerEnabled(): boolean;

  /** 대기 중인 변화가 있는지 바뀌면 알린다. */
  setCapturePending(pending: boolean): void;
}

/** 에지 검출기에 닿기를 기다리는 레벨 변화 */
interface CaptureEdge {
  /** 소스 레벨이 바뀐 사이클 */
  start: number;
  /** 에지 검출기에 닿는 사이클 */
  cycle: number;
  /** 레벨이 이 사이클 수보다 먼저 되돌아오면 보이지 않는다. */
  minWidth: number;
  level: boolean;
  /** 에지 검출기의 레벨만 바꾸고 에지를 알리지 않는다. */
  silent?: boolean;
}

/**
 * 입력 캡처의 대기열이다. `AVRTimer`가 만든다.
 *
 * @internal
 */
export class InputCaptureUnit implements ClockGate {
  private pinLevel = false;
  // ACIC가 켜져 소스가 ACO인지 여부
  private analogSelected = false;
  // 선택한 소스의 현재 레벨
  private sourceLevel = false;
  // 에지 검출기가 마지막으로 본 레벨
  private detectorLevel = false;
  // 에지가 생긴 순서이고 레벨이 번갈아 나온다. 앞 항목보다 먼저 처리하는 항목은 없다.
  private readonly pending: CaptureEdge[] = [];
  private draining = false;
  // 클록이 멈춘 사이클. 동작 중이면 -1이다.
  private stoppedAt = -1;

  constructor(
    private readonly cpu: CPU,
    private readonly timer: InputCaptureTimer,
    readonly domain: ClockDomain,
  ) {
    cpu.addClockGate(this);
  }

  stop() {
    this.stoppedAt = this.cpu.cycles;
  }

  // 에뮬레이터 정책: 멈춘 동안의 레벨 변화는 에지가 아니다. 에지 검출기의 레벨만 지금 소스에 맞춘다.
  resume() {
    const stoppedCycles = this.cpu.cycles - this.stoppedAt;
    this.stoppedAt = -1;
    const { pending, sourceLevel } = this;
    for (const edge of pending) {
      edge.start += stoppedCycles;
      edge.cycle += stoppedCycles;
    }
    const last = pending[pending.length - 1];
    if (!last) {
      this.detectorLevel = sourceLevel;
    } else if (last.level !== sourceLevel) {
      const { start, cycle } = last;
      pending.push({ start, cycle, minWidth: 0, level: sourceLevel, silent: true });
    }
  }

  /** 대기 항목을 버리고 소스를 핀으로 되돌려 모든 레벨을 `level`로 맞춘다. 에지는 만들지 않는다. */
  reset(level: boolean) {
    this.pinLevel = level;
    this.analogSelected = false;
    this.sourceLevel = level;
    this.detectorLevel = level;
    this.pending.length = 0;
    this.stoppedAt = -1;
    this.schedule();
  }

  /** ICPn 핀을 처음 연결할 때의 레벨이다. 에지는 만들지 않는다. */
  attachPin(level: boolean) {
    this.pinLevel = level;
    if (!this.analogSelected) {
      this.sourceLevel = level;
      this.detectorLevel = level;
    }
  }

  /** ICPn 핀의 레벨을 알린다. 호출 시점의 `cpu.cycles`가 변화 시각이다. */
  setPinLevel(level: boolean) {
    this.pinLevel = level;
    if (!this.analogSelected) {
      this.changeSource(level);
    }
  }

  /** 소스를 ACO나 핀으로 바꾼다. 두 레벨이 다르면 에지가 된다(16.6.1). */
  selectAnalogSource(enabled: boolean, aco: boolean) {
    this.analogSelected = enabled;
    this.changeSource(enabled ? aco : this.pinLevel);
  }

  /** ACO의 레벨을 알린다. 소스가 ACO가 아니면 무시한다. */
  setAnalogLevel(aco: boolean) {
    if (this.analogSelected) {
      this.changeSource(aco);
    }
  }

  private changeSource(level: boolean) {
    if (level === this.sourceLevel) {
      return;
    }
    this.sourceLevel = level;
    if (this.stoppedAt >= 0) {
      return;
    }
    const { pending } = this;
    const now = this.cpu.cycles;
    // 동기화기는 사이클마다 한 번, 노이즈 캔슬러는 네 번 같은 값을 봐야 변화를 넘긴다.
    // 그보다 짧게 끝난 앞의 변화는 지운다. 기준은 그 변화가 생길 때의 ICNCn이다.
    const last = pending[pending.length - 1];
    if (last && now - last.start < last.minWidth) {
      pending.pop();
    }
    const previous = pending.length ? pending[pending.length - 1].level : this.detectorLevel;
    if (level !== previous) {
      const filtered = this.timer.noiseCancelerEnabled();
      pending.push({
        start: now,
        cycle: now + CAPTURE_SYNC_CYCLES + (filtered ? NOISE_CANCELER_CYCLES : 0),
        minWidth: filtered ? NOISE_CANCELER_CYCLES : 1,
        level,
      });
    }
    this.schedule();
  }

  /** `now`까지 에지 검출기에 닿은 변화를 시각 순서대로 처리한다. */
  drain(now: number) {
    // 카운터를 진행하는 동안 핀 리스너를 거쳐 다시 들어올 수 있다.
    if (this.draining) {
      return;
    }
    this.draining = true;
    const until = this.stoppedAt < 0 ? now : Math.min(now, this.stoppedAt);
    try {
      let edge = this.pending[0];
      while (edge && edge.cycle <= until) {
        // 카운터를 진행하는 동안 생긴 변화는 이 항목 뒤에 쌓인다. 그래서 진행한 뒤에 꺼낸다.
        this.timer.advanceTo(edge.cycle);
        // 진행하는 동안 리셋하면 대기 항목이 사라진다.
        if (this.pending[0] !== edge) {
          break;
        }
        this.pending.shift();
        this.detectorLevel = edge.level;
        if (!edge.silent) {
          this.timer.edgeDetected(edge.level);
        }
        edge = this.pending[0];
      }
    } finally {
      this.draining = false;
      this.schedule();
    }
  }

  // 타이머가 멈춰 있어도 가장 이른 대기 항목의 사이클에 처리하도록 예약한다.
  private schedule() {
    const { cpu, pending, drainEvent } = this;
    cpu.clearClockEvent(drainEvent);
    const next = pending[0];
    if (next) {
      cpu.addDomainClockEvent(drainEvent, next.cycle - cpu.cycles, this.domain);
    }
    this.timer.setCapturePending(!!next);
  }

  private readonly drainEvent = () => this.drain(this.cpu.cycles);
}
