// check-package.mjs가 tarball을 설치한 디렉터리에 복사해 타입 검사한다. 실행하지 않는다.
// 패키지 사용자가 deep import 없이 공개 진입점의 타입만으로 주변장치를 연결할 수 있어야 한다.

import {
  atmega2560,
  atmega328p,
  ATtinyTimer1,
  attiny85,
  AVRADC,
  AVRAnalogComparator,
  AVRAnalogInputs,
  AVRIOPort,
  AVRPowerReduction,
  AVRResetController,
  AVRSelfProgramming,
  AVRSleepController,
  AVRSPI,
  AVRTimer,
  AVRTWI,
  AVRUSART,
  AVRUSI,
  CPU,
  ResetCause,
  SleepMode,
  type BODSleepConfig,
} from '@cp949/avr8js';
import * as avr8js from '@cp949/avr8js';
import type {
  ADCAutoTriggerSource,
  ADCConfig,
  ADCMuxInput,
  ADCTriggerSource,
  AnalogComparatorPin,
  AVRAnalogComparatorConfig,
  AVRBootLayout,
  AVRBootSelfProgrammingConfig,
  AVRChipConfig,
  AVRChipMemory,
  AVRClockEventCallback,
  AVRCPUConfig,
  AVRDigitalInputDisable,
  AVRFuseBit,
  AVRFuses,
  AVRInterruptConfig,
  AVRPinOverrideRules,
  AVRPortConfig,
  AVRPullUpDisable,
  AVRSelfProgrammingCommonConfig,
  AVRSelfProgrammingConfig,
  AVRTinySelfProgrammingConfig,
  CPUMemoryHook,
  CPUMemoryReadHook,
  CPUMemoryReadHooks,
  CPUOptions,
  CPUResetListener,
  InputCaptureAnalogSink,
  PinEdgeListener,
  PowerReductionBit,
  PowerReductionConfig,
  PowerReductionRegister,
  ResetConfig,
  SleepConfig,
  SPIByteTransferCallback,
  SPIConfig,
  AVRTimerConfig,
  TimerDividers,
  TWISlaveResponse,
  USARTConfig,
  USARTConfigurationChangeCallback,
  USARTLineTransmitCallback,
  USARTMspimTransferCallback,
  USARTReceiveOptions,
  USARTTransmitCallback,
  USIConfig,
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
  const onByteTransmit: USARTTransmitCallback = (value, bit8) => (bit8 ? value | 0x100 : value);
  const onLineTransmit: USARTLineTransmitCallback = (line) => line.trim();
  const onConfigurationChange: USARTConfigurationChangeCallback = () => {};
  usart.onByteTransmit = onByteTransmit;
  usart.onLineTransmit = onLineTransmit;
  usart.onConfigurationChange = onConfigurationChange;
  const onMspimTransfer: USARTMspimTransferCallback = (mosi) => mosi ^ 0xff;
  usart.onMspimTransfer = onMspimTransfer;
  const receiveOptions: USARTReceiveOptions = { firstStopBit: false, parityError: true };
  const accepted: boolean = usart.writeByte(0x1a5, true, receiveOptions);
  void accepted;

  const onByte: SPIByteTransferCallback = (value) => spi.completeTransfer(value);
  spi.onByte = onByte;
  spi.onMasterTransfer = (value, complete) => {
    cpu.addClockEvent(() => complete(value ^ 0xff), spi.transferCycles);
  };

  const edgeListener: PinEdgeListener = (pinValue) => !pinValue;
  const unsubscribe: () => void = port.addPinEdgeListener(0, edgeListener);
  unsubscribe();

  // 출력 덮어쓰기와 리셋 연결은 라이브러리 내부 API라 배포 타입에 없다.
  // @ts-expect-error 내부 API
  port.overridePin({}, 0, 2);
  // @ts-expect-error 덮어쓰기 모드는 내부 API의 인자라 공개하지 않는다.
  void avr8js.PinOverrideMode;
  // @ts-expect-error 내부 API
  port.setOpenDrain(0);
  // @ts-expect-error 내부 API
  void port.hostDrivenPins;
  // @ts-expect-error 내부 API
  void port.firstDriveListeners;
  // @ts-expect-error 내부 API
  port.reset();
  // @ts-expect-error 내부 API
  cpu.onIOReset = null;
  // @ts-expect-error 내부 API
  cpu.portAttachedListeners.clear();
  const overrideRules: AVRPinOverrideRules = { modulatorPins: 0x80, orPins: 0x03 };
  const modulatorPort: AVRPortConfig = { ...atmega328p.ports.portB, overrideRules };

  const resetListener: CPUResetListener = (cause) => cause === ResetCause.Watchdog;
  cpu.addResetListener(resetListener);
  const resetConfig: ResetConfig = atmega328p.cpu.reset;
  new AVRResetController(cpu, resetConfig);
  cpu.reset(ResetCause.External);
  cpu.reset();

  const { timer0 } = atmega328p.timers;
  const dividers: TimerDividers = { ...timer0.dividers, 5: 128 };
  return { ...timer0, dividers, modulatorPort };
}

export function createCPU() {
  const { memory } = atmega328p;
  const fuses: Partial<AVRFuses> = { high: 0xd9 };
  const boot: AVRBootLayout = { bootSizeWords: [0x800, 0x400, 0x200, 0x100], fuseByte: 'high' };
  const options: CPUOptions = { ...memory, fuses, boot };
  return new CPU(new Uint16Array(memory.flashBytes / 2), options);
}

export function connectMega(cpu: CPU) {
  const chip: AVRChipConfig = atmega2560;
  const { timer5 } = atmega2560.timers;
  const { usart3 } = atmega2560.usarts;
  const { portL } = atmega2560.ports;
  // @ts-expect-error ATmega2560에는 timer6이 없다.
  void atmega2560.timers.timer6;
  // @ts-expect-error ATmega2560에는 portI가 없다.
  void atmega2560.ports.portI;
  new AVRIOPort(cpu, portL);
  new AVRUSART(cpu, usart3, 16e6);
  return { chip, timer5 };
}

export function connectComparator(timer: AVRTimer) {
  // 아날로그 비교기를 직접 모델링하는 사용자가 타이머를 캡처 싱크로 받는다.
  const sink: InputCaptureAnalogSink = timer;
  sink.setAnalogCaptureSource(true, false);
  sink.analogComparatorOutputChanged(true);

  const config: AVRTimerConfig = {
    ...atmega328p.timers.timer1,
    captureInputPort: 0,
    captureInputPin: 0,
    ICF: 0,
    ICIE: 0,
    analogCaptureSource: false,
    TIMSKReserved: undefined,
  };
  return config;
}

export function connectADC(cpu: CPU) {
  const inputs = new AVRAnalogInputs(atmega328p.adc.numChannels);
  inputs.setChannel(0, 2.5);
  const adc = new AVRADC(cpu, atmega328p.adc, inputs);
  adc.temperatureVoltage = 0.38;
  adc.readVoltage = (input: ADCMuxInput) => adc.analogInputs.getChannel(input.type);
  const source: ADCTriggerSource = { flagRegister: 0x38, flagMask: 1 << 5 };
  const autoTriggerSources: ADCAutoTriggerSource[] = ['free-running', null, source];
  const config: ADCConfig = {
    ...atmega328p.adc,
    admuxWritableMask: 0xff,
    adcsrbWritableMask: 0xe7,
    autoTriggerSources,
  };
  const digitalInputDisable: AVRDigitalInputDisable = { register: 0x34, pins: [0, 1, null] };
  const port: AVRPortConfig = {
    ...attiny85.ports.portB,
    digitalInputDisable: [digitalInputDisable],
  };
  const unwatch: () => void = cpu.watchInterruptFlag(0x35, 0x01, () => {});
  unwatch();
  // @ts-expect-error 채널 배열은 analogInputs로 옮겼다.
  void adc.channelValues;
  // @ts-expect-error 변환 시간 getter는 없다.
  void adc.sampleCycles;
  // @ts-expect-error DIDRn은 포트 설정에 있다.
  void atmega328p.adc.DIDR0;
  return { config, port };
}

export function connectAnalogComparator(cpu: CPU) {
  const adc = new AVRADC(cpu, atmega328p.adc);
  const timer1 = new AVRTimer(cpu, atmega328p.timers.timer1);
  const config: AVRAnalogComparatorConfig = atmega328p.comparator;
  const comparator = new AVRAnalogComparator(cpu, config, adc, timer1);
  const pin: AnalogComparatorPin = 'AIN1';
  comparator.analogInputs.setComparatorPin(pin, 1.5);
  comparator.analogInputs.addListener(() => {});
  comparator.syncCycles = 1;
  adc.addMuxListener(() => {});
  const mux: number | null = adc.comparatorMux;
  new AVRAnalogComparator(cpu, atmega2560.comparator);
  const tinyAdc: ADCConfig = {
    ...attiny85.adc,
    refs2Mask: 0x10,
    differentialAlwaysBipolar: false,
    bipolarInputMask: 0x80,
    polarityReversalMask: 0x20,
    referenceChangeExtendsConversion: true,
    temperatureVoltage: 0.32,
  };
  // @ts-expect-error 비교기 핀은 AIN0과 AIN1이다.
  comparator.analogInputs.setComparatorPin('AIN2', 1);
  return { mux, tinyAdc, tiny: attiny85.comparator };
}

export function connectSleep(cpu: CPU) {
  const config: SleepConfig = atmega328p.sleep;
  const controller = new AVRSleepController(cpu, config);
  const mode: SleepMode | null = controller.mode;
  // @ts-expect-error 지운 API
  void controller.approximated;
  const wakeUp = config.wakeUpVectors?.[SleepMode.PowerDown];
  const startUp: number | undefined = config.startUpCycles?.[SleepMode.PowerDown];
  const bodSleep: BODSleepConfig = { register: 0x55, bodsMask: 0x80, bodseMask: 0x04 };
  const asyncEdge: boolean | undefined = atmega2560.ports.portD.externalInterrupts[0]?.asyncEdge;
  // 클록 영역은 내부 API다. 공개 addClockEvent의 인자는 그대로 둘이다.
  // @ts-expect-error 내부 API
  void avr8js.ClockDomain;
  // @ts-expect-error 내부 API
  void cpu.addDomainClockEvent;
  // @ts-expect-error 영역 인자는 공개 API가 아니다.
  cpu.addClockEvent(() => {}, 1, 1);
  // @ts-expect-error 내부 API
  void cpu.stoppedClocks;
  // @ts-expect-error 내부 API
  void cpu.addClockGate;
  // @ts-expect-error 내부 API
  void cpu.clockPrescaler;
  // @ts-expect-error 내부 API
  cpu.addSharedMemoryWriteHook(0x55, 1, () => true);
  // @ts-expect-error 내부 필드
  void atmega328p.timers.timer2.clockDomain;
  const sleeping: boolean = cpu.sleeping;
  cpu.maxStallSkipCycles = 512;
  new AVRADC(cpu, attiny85.adc).startConversionOnSleep();
  const pullUpDisable: AVRPullUpDisable = { register: 0x55, mask: 0x40 };
  const port: AVRPortConfig = { ...attiny85.ports.portB, pullUpDisable };
  const custom: SleepConfig = { ...attiny85.sleep, modes: [SleepMode.Idle, null] };
  // @ts-expect-error 읽기 전용
  cpu.sleeping = true;
  // 정지 기구와 슬립 연결은 라이브러리 내부 API라 배포 타입에 없다.
  // @ts-expect-error 내부 API
  cpu.stallUntil = 0;
  // @ts-expect-error 내부 API
  cpu.skipStall();
  // @ts-expect-error 내부 API
  cpu.sleepHandler = null;
  // @ts-expect-error 내부 API
  void cpu.noiseReductionListeners;
  // @ts-expect-error 내부 API
  cpu.fallAsleep();
  // @ts-expect-error 내부 API
  cpu.continueSleep();
  // @ts-expect-error 개별 설정 export는 없다.
  void avr8js.sleepConfig;
  const values = { wakeUp, startUp, bodSleep, asyncEdge };
  return { mode, sleeping, port, custom, values, mega: atmega2560.sleep };
}

export function connectPowerReduction(cpu: CPU) {
  const config: PowerReductionConfig = atmega2560.power;
  const registers: ReadonlyArray<PowerReductionRegister> = config.registers;
  const controller = new AVRPowerReduction(cpu, config);
  const bit: PowerReductionBit | undefined = atmega328p.timers.timer0.powerReduction;
  const timer: AVRTimerConfig = {
    ...atmega328p.timers.timer1,
    powerReduction: { register: 0x64, mask: 0x08 },
  };
  const usart: USARTConfig = { ...atmega328p.usarts.usart0, powerReduction: bit };
  const chip: AVRChipConfig = {
    ...attiny85,
    power: { registers: [{ address: 0x40, mask: 0x0f }] },
  };
  // @ts-expect-error 상태 조회 API는 없다.
  void controller.isStopped;
  // PRR과 클록 영역의 연결은 라이브러리 내부 API라 배포 타입에 없다.
  // @ts-expect-error 내부 API
  cpu.setPowerReduction(0);
  // @ts-expect-error 내부 API
  void cpu.powerReductionDomain;
  // @ts-expect-error 내부 API
  void cpu.isPowerReduced;
  // @ts-expect-error 칩별 설정은 묶음으로만 공개한다.
  void avr8js.powerReductionConfig;
  return { registers, timer, usart, chip };
}

export function connectSelfProgramming() {
  const cpu = new CPU(new Uint16Array(atmega328p.memory.flashBytes / 2), atmega328p.memory);
  const start: number = cpu.bootStartWord;
  const vector: number = cpu.resetVector;
  const chip: AVRChipConfig = atmega328p;
  const config: AVRSelfProgrammingConfig = chip.spm ?? atmega328p.spm;
  const selfProgramming = new AVRSelfProgramming(cpu, config, 16e6);
  selfProgramming.onPageErase = (page: number) => void page;
  selfProgramming.onPageWrite = (page: number, words: Uint16Array) => void [page, words];
  const mega: AVRBootSelfProgrammingConfig = { ...atmega2560.spm, programmingTimeUs: 3700 };
  const tiny: AVRTinySelfProgrammingConfig = attiny85.spm;
  const common: AVRSelfProgrammingCommonConfig = tiny;
  const boot: AVRBootLayout | undefined = atmega328p.memory.boot;
  // @ts-expect-error 읽기 전용
  cpu.bootStartWord = 0;
  // @ts-expect-error 읽기 전용
  cpu.resetVector = 0;
  // 자기 프로그래밍과 벡터 이동의 연결은 라이브러리 내부 API라 배포 타입에 없다.
  // @ts-expect-error 내부 API
  cpu.spmHandler = null;
  // @ts-expect-error 내부 API
  cpu.lpmSpecialUntil = 0;
  // @ts-expect-error 내부 API
  void cpu.lpmSpecialRead;
  // @ts-expect-error 내부 API
  cpu.interruptVectorBase = 0;
  // @ts-expect-error 내부 API
  cpu.interruptInhibitUntil = 0;
  // @ts-expect-error 내부 API
  cpu.flashBusyUntil = 0;
  // @ts-expect-error 내부 API
  cpu.eepromBusyUntil = 0;
  // @ts-expect-error 내부 API
  void cpu.eepromWriteListeners;
  // @ts-expect-error 내부 API
  cpu.addNotifyingWriteHook(0x55, 0x10, () => false);
  // @ts-expect-error 칩별 설정은 묶음으로만 공개한다.
  void avr8js.atmega328pSelfProgrammingConfig;
  return { start, vector, mega, tiny, common, boot };
}

// 호스트가 외부 마스터를 흉내 내고, eventHandler가 중재 상실을 알린다.
export function connectTWISlave(cpu: CPU) {
  const twi = new AVRTWI(cpu, atmega328p.twi, 16e6);
  twi.onSclReleased = () => {
    const response: TWISlaveResponse = twi.busWrite(0x12);
    void response;
  };
  twi.onSclReleased = null;
  const started: boolean = twi.busStart();
  const addressed: TWISlaveResponse = twi.busAddress(0x50, true);
  const read: number | null = twi.busRead(false);
  const stopped: boolean = twi.busStop() && twi.busError();
  void [started, addressed, read, stopped];
  twi.completeArbitrationLost();
  twi.completeArbitrationLost(0x50, false);
}

// 호스트가 외부 SPI 마스터를 흉내 내고, USI는 칩 묶음의 설정으로 만든다.
export function connectSerialSlaves(cpu: CPU, port: AVRIOPort) {
  const spiConfig: SPIConfig = { ...atmega328p.spi, slaveSelect: { port: 0x25, pin: 2 } };
  const spi = new AVRSPI(cpu, spiConfig, 16e6);
  const miso: number = spi.slaveTransfer(0x5a);
  const usiConfig: USIConfig = attiny85.usi;
  new AVRUSI(cpu, port, usiConfig);
  const chip: AVRChipConfig = { ...attiny85, usi: usiConfig };
  // @ts-expect-error 이전 생성자 인자는 없다.
  new AVRUSI(cpu, port, 0x36, 0, 2);
  // @ts-expect-error 내부 API
  void cpu.watchInterruptFlagSet;
  return { miso, chip, slaveSelect: atmega2560.spi.slaveSelect };
}

export function connectTiny(cpu: CPU) {
  const chip: AVRChipConfig = attiny85;
  // 묶음 타입으로 받으면 ADC는 없을 수 있다.
  // @ts-expect-error 선택 필드
  void chip.adc.ADMUX;
  // ATtiny85 묶음을 그대로 쓰면 ADC 설정이 있다.
  new AVRADC(cpu, attiny85.adc);
  // @ts-expect-error 개별 설정 export는 없다.
  void avr8js.attinyTimer1Config;
  new AVRIOPort(cpu, attiny85.ports.portB);
  new ATtinyTimer1(cpu, attiny85.attinyTimer1);
  return chip;
}

// USART·SPI·TWI가 없는 칩도 같은 묶음 타입으로 표현한다.
export function defineChip(): AVRChipConfig {
  const memory: AVRChipMemory = { flashBytes: 0x2000, dataBytes: 0x260, eepromBytes: 512 };
  const { adc, eeprom, watchdog, clock } = atmega328p;
  const cpu: AVRCPUConfig = {
    reset: {
      MCUSR: 0x54,
      flags: { [ResetCause.PowerOn]: 1 },
      ioStart: 0x20,
      ioEnd: 0x5f,
      preservedRegisters: [],
    },
  };
  // 퓨즈 비트 위치는 클록과 워치독 설정에 둔다.
  const WDTON: AVRFuseBit = { fuseByte: 'high', mask: 0x10 };
  return {
    name: 'custom',
    memory,
    cpu,
    timers: {},
    ports: {},
    adc,
    eeprom,
    watchdog: { ...watchdog, WDTON },
    clock: { CLKPR: clock.CLKPR },
  };
}
