// check-package.mjs가 tarball을 설치한 디렉터리에 복사해 타입 검사한다. 실행하지 않는다.
// 패키지 사용자가 deep import 없이 공개 진입점의 타입만으로 주변장치를 연결할 수 있어야 한다.

import { atmega328p, AVRIOPort, AVRSPI, AVRUSART, CPU } from '@cp949/avr8js';
import type {
  AVRBootLayout,
  AVRChipConfig,
  AVRChipMemory,
  AVRClockEventCallback,
  AVRFuses,
  AVRInterruptConfig,
  CPUMemoryHook,
  CPUMemoryReadHook,
  CPUMemoryReadHooks,
  CPUOptions,
  ExternalClockListener,
  SPIByteTransferCallback,
  TimerDividers,
  USARTConfig,
  USARTConfigurationChangeCallback,
  USARTLineTransmitCallback,
  USARTTransmitCallback,
} from '@cp949/avr8js';

export function connectPeripherals(cpu: CPU, spi: AVRSPI, port: AVRIOPort) {
  const interrupt: AVRInterruptConfig = {
    address: 2,
    enableRegister: 0x3d,
    enableMask: 1,
    flagRegister: 0x3c,
    flagMask: 1,
  };
  cpu.setInterruptFlag(interrupt);
  cpu.updateInterruptEnable(interrupt, 1);
  cpu.clearInterruptByFlag(interrupt, 1);

  const readHook: CPUMemoryReadHook = (address) => address & 0xff;
  const readHooks: CPUMemoryReadHooks = cpu.readHooks;
  readHooks[0x40] = readHook;

  const writeHook: CPUMemoryHook = (value, _oldValue, address) => {
    cpu.data[address] = value & 0x0f;
    return true;
  };
  cpu.addWriteHook(0x40, 0x0f, writeHook);

  const clockEvent: AVRClockEventCallback = () => {};
  cpu.addClockEvent(clockEvent, 1);

  const usartConfig: USARTConfig = { ...atmega328p.usarts.usart0 };
  const usart = new AVRUSART(cpu, usartConfig, 16e6);
  const onByteTransmit: USARTTransmitCallback = (value) => value.toFixed();
  const onLineTransmit: USARTLineTransmitCallback = (line) => line.trim();
  const onConfigurationChange: USARTConfigurationChangeCallback = () => {};
  usart.onByteTransmit = onByteTransmit;
  usart.onLineTransmit = onLineTransmit;
  usart.onConfigurationChange = onConfigurationChange;

  const onByte: SPIByteTransferCallback = (value) => spi.completeTransfer(value);
  spi.onByte = onByte;

  const clockListener: ExternalClockListener = (pinValue) => !pinValue;
  port.externalClockListeners[0] = clockListener;

  const { timer0 } = atmega328p.timers;
  const dividers: TimerDividers = { ...timer0.dividers, 5: 128 };
  return { ...timer0, dividers };
}

export function createCPU() {
  const { memory } = atmega328p;
  const fuses: Partial<AVRFuses> = { high: 0xd9 };
  const boot: AVRBootLayout = { bootSizeWords: [0x800, 0x400, 0x200, 0x100], fuseByte: 'high' };
  const options: CPUOptions = { ...memory, fuses, boot };
  return new CPU(new Uint16Array(memory.flashBytes / 2), options);
}

// USART·SPI·TWI가 없는 칩도 같은 묶음 타입으로 표현한다.
export function defineChip(): AVRChipConfig {
  const memory: AVRChipMemory = { flashBytes: 0x2000, dataBytes: 0x260, eepromBytes: 512 };
  const { adc, eeprom, watchdog, clock } = atmega328p;
  return { name: 'custom', memory, timers: {}, ports: {}, adc, eeprom, watchdog, clock };
}
