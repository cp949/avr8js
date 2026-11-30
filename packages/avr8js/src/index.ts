// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

export { atmega2560 } from './chips/atmega2560';
export { atmega328p } from './chips/atmega328p';
export { attiny85 } from './chips/attiny85';
export type { AVRChipConfig, AVRChipMemory, AVRCPUConfig } from './chips/types';
export { CPU, ResetCause } from './cpu/cpu';
export type {
  AVRBootLayout,
  AVRClockEventCallback,
  AVRFuseBit,
  AVRFuses,
  AVRInterruptConfig,
  CPUMemoryHook,
  CPUMemoryReadHook,
  CPUMemoryReadHooks,
  CPUOptions,
  CPUResetListener,
} from './cpu/cpu';
export { avrInstruction } from './cpu/instruction';
export { avrInterrupt } from './cpu/interrupt';
export { ADCMuxInputType, ADCReference, AVRADC } from './peripherals/adc';
export type {
  ADCAutoTriggerSource,
  ADCConfig,
  ADCMuxConfiguration,
  ADCMuxInput,
  ADCTriggerSource,
} from './peripherals/adc';
export { AVRAnalogComparator } from './peripherals/analog-comparator';
export type { AVRAnalogComparatorConfig } from './peripherals/analog-comparator';
export { AVRAnalogInputs } from './peripherals/analog-inputs';
export type { AnalogComparatorPin } from './peripherals/analog-inputs';
export { AVRClock } from './peripherals/clock';
export type { AVRClockConfig } from './peripherals/clock';
export { AVREEPROM, EEPROMMemoryBackend } from './peripherals/eeprom';
export type { AVREEPROMConfig, EEPROMBackend } from './peripherals/eeprom';
export { AVRIOPort, PinState } from './peripherals/gpio';
export type {
  AVRDigitalInputDisable,
  AVRExternalInterrupt,
  AVRPinChangeInterrupt,
  AVRPinOverrideRules,
  AVRPortConfig,
  AVRPullUpDisable,
  GPIOListener,
  PinEdgeListener,
} from './peripherals/gpio';
export { AVRPowerReduction } from './peripherals/power-reduction';
export type {
  PowerReductionBit,
  PowerReductionConfig,
  PowerReductionRegister,
} from './peripherals/power-reduction';
export { AVRResetController } from './peripherals/reset';
export type { ResetConfig } from './peripherals/reset';
export { AVRSelfProgramming } from './peripherals/self-programming';
export type {
  AVRBootSelfProgrammingConfig,
  AVRSelfProgrammingCommonConfig,
  AVRSelfProgrammingConfig,
  AVRTinySelfProgrammingConfig,
} from './peripherals/self-programming';
export { AVRSleepController, SleepMode } from './peripherals/sleep';
export type { BODSleepConfig, SleepConfig } from './peripherals/sleep';
export { AVRSPI } from './peripherals/spi';
export type { SPIByteTransferCallback, SPIConfig, SPITransferCallback } from './peripherals/spi';
export { AVRTimer } from './peripherals/timer';
export type { AVRTimerConfig, TimerDividers } from './peripherals/timer';
export type { InputCaptureAnalogSink } from './peripherals/timer-input-capture';
export { ATtinyTimer1 } from './peripherals/timer-attiny';
export type { ATtinyTimer1Config } from './peripherals/timer-attiny';
export * from './peripherals/twi';
export { AVRUSART } from './peripherals/usart';
export type {
  USARTConfig,
  USARTConfigurationChangeCallback,
  USARTLineTransmitCallback,
  USARTMspimTransferCallback,
  USARTReceiveOptions,
  USARTTransmitCallback,
} from './peripherals/usart';
export { AVRUSI } from './peripherals/usi';
export type { USIConfig } from './peripherals/usi';
export { AVRWatchdog } from './peripherals/watchdog';
export type { WatchdogConfig } from './peripherals/watchdog';
