// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/** 아날로그 핀에 걸린 칩 밖의 전압이다. `AVRADC`와 `AVRAnalogComparator`가 읽는다. */

/** 아날로그 비교기의 입력 핀 */
export type AnalogComparatorPin = 'AIN0' | 'AIN1';

export class AVRAnalogInputs {
  private readonly channels: number[];
  private readonly comparatorPins: Record<AnalogComparatorPin, number> = { AIN0: 0, AIN1: 0 };
  private readonly listeners: (() => void)[] = [];

  /** @param numChannels ADC 채널 수 */
  constructor(readonly numChannels: number) {
    this.channels = Array.from({ length: numChannels }, () => 0);
  }

  /**
   * ADC 채널의 전압을 정한다. `CPU.reset()`은 값을 바꾸지 않는다.
   *
   * @throws RangeError `channel`이 0 이상 `numChannels` 미만의 정수가 아닌 경우
   */
  setChannel(channel: number, volts: number) {
    if (!Number.isInteger(channel) || channel < 0 || channel >= this.numChannels) {
      throw new RangeError(
        `ADC channel must be an integer between 0 and ${this.numChannels - 1}: ${channel}`,
      );
    }
    if (this.channels[channel] !== volts) {
      this.channels[channel] = volts;
      this.notify();
    }
  }

  /** ADC 채널의 전압이다. 정하지 않은 채널은 0V다. */
  getChannel(channel: number): number {
    return this.channels[channel] ?? 0;
  }

  /**
   * AIN0이나 AIN1의 전압을 정한다. 핀의 디지털 레벨과 상관없는 값이다.
   * `CPU.reset()`은 값을 바꾸지 않는다.
   */
  setComparatorPin(pin: AnalogComparatorPin, volts: number) {
    if (this.comparatorPins[pin] !== volts) {
      this.comparatorPins[pin] = volts;
      this.notify();
    }
  }

  /** AIN0이나 AIN1의 전압이다. 정하지 않은 핀은 0V다. */
  getComparatorPin(pin: AnalogComparatorPin): number {
    return this.comparatorPins[pin];
  }

  /** 채널이나 비교기 핀의 전압이 바뀐 직후 `listener`를 부른다. 같은 값을 다시 쓰면 부르지 않는다. */
  addListener(listener: () => void) {
    this.listeners.push(listener);
  }

  private notify() {
    for (const listener of this.listeners) {
      listener();
    }
  }
}
