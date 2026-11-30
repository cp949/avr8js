// check-package.mjs가 tarball을 설치한 디렉터리에 복사해 타입 검사한다. 실행하지 않는다.
// 패키지 사용자가 deep import 없이 공개 진입점의 타입만으로 주변장치를 연결할 수 있어야 한다.

import { AVRIOPort, AVRSPI, AVRUSART, CPU, timer0Config, usart0Config } from '@cp949/avr8js';
import type {
  AVRClockEventCallback,
  AVRInterruptConfig,
  CPUMemoryReadHook,
  CPUMemoryReadHooks,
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

  const clockEvent: AVRClockEventCallback = () => {};
  cpu.addClockEvent(clockEvent, 1);

  const usartConfig: USARTConfig = { ...usart0Config };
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

  const dividers: TimerDividers = { ...timer0Config.dividers, 5: 128 };
  return { ...timer0Config, dividers };
}
