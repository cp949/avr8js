// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/** 아날로그 핀에 걸린 칩 밖의 전압이다. `AVRADC`가 읽는다. */

export class AVRAnalogInputs {
  private readonly channels: number[];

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
    this.channels[channel] = volts;
  }

  /** ADC 채널의 전압이다. 정하지 않은 채널은 0V다. */
  getChannel(channel: number): number {
    return this.channels[channel] ?? 0;
  }
}
