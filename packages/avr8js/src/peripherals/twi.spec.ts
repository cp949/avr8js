// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { describe, expect, it, vi } from 'vitest';
import { atmega328p } from '../chips/atmega328p';
import { CPU } from '../cpu/cpu';
import { AVRResetController } from './reset';
import { AVRTWI } from './twi';

const { twi: twiConfig } = atmega328p;

const FREQ_16MHZ = 16e6;

// CPU registers
const SREG = 95;

// TWI Registers
const TWBR = 0xb8;
const TWSR = 0xb9;
const TWAR = 0xba;
const TWDR = 0xbb;
const TWCR = 0xbc;
const TWAMR = 0xbd;

// Register bit names
const TWIE = 1;
const TWEN = 4;
const TWSTO = 0x10;
const TWSTA = 0x20;
const TWWC = 0x08;
const TWINT = 0x80;

describe('TWI', () => {
  it('should correctly calculate the sclFrequency from TWBR', () => {
    const cpu = new CPU(new Uint16Array(1024));
    const twi = new AVRTWI(cpu, twiConfig, FREQ_16MHZ);
    cpu.writeData(TWBR, 0x48);
    cpu.writeData(TWSR, 0); // prescaler: 1
    expect(twi.sclFrequency).toEqual(100000);
  });

  it('should take the prescaler into consideration when calculating sclFrequency', () => {
    const cpu = new CPU(new Uint16Array(1024));
    const twi = new AVRTWI(cpu, twiConfig, FREQ_16MHZ);
    cpu.writeData(TWBR, 0x03);
    cpu.writeData(TWSR, 0x01); // prescaler: 4
    expect(twi.sclFrequency).toEqual(400000);
  });

  it('should trigger data an interrupt if TWINT is set', () => {
    const cpu = new CPU(new Uint16Array(1024));
    const twi = new AVRTWI(cpu, twiConfig, FREQ_16MHZ);
    cpu.writeData(TWCR, TWIE);
    cpu.data[SREG] = 0x80; // SREG: I-------
    twi.completeStart(); // This will set the TWINT flag
    cpu.tick();
    expect(cpu.pc).toEqual(0x30); // 2-wire Serial Interface Vector
    // 인터럽트 응답 4사이클(데이터시트 Interrupt Response Time)
    expect(cpu.cycles).toEqual(4);
    // 데이터시트 22.9.2 TWCR: TWINT는 인터럽트 벡터를 실행해도 지워지지 않는다.
    expect(cpu.data[TWCR] & TWINT).toEqual(TWINT);
  });

  // 데이터시트 22.9.2 TWCR: TWINT는 소프트웨어가 1을 써서만 지운다. TWIE와 TWINT가 1인 동안 인터럽트를 요청한다.
  describe('TWCR 쓰기와 TWINT', () => {
    const TWI_VECTOR = 0x30;

    function createTWI() {
      const cpu = new CPU(new Uint16Array(1024));
      const twi = new AVRTWI(cpu, twiConfig, FREQ_16MHZ);
      // TWCR 쓰기로 예약한 버스 동작은 1사이클 뒤에 실행된다.
      const runBusOperation = () => {
        cpu.cycles++;
        cpu.tick();
      };
      const acceptInterrupt = () => {
        cpu.pc = 0;
        cpu.data[SREG] = 0x80;
        cpu.tick();
      };
      return { cpu, twi, runBusOperation, acceptInterrupt };
    }

    it('리셋 직후 TWCR은 0x00이고 TWSR은 0xf8이다', () => {
      const { cpu } = createTWI();

      expect(cpu.data[TWCR]).toEqual(0);
      expect(cpu.data[TWSR]).toEqual(0xf8);
    });

    it('STOP이 끝나면 TWSTO를 지우고 TWINT를 세우지 않는다', () => {
      const { cpu, runBusOperation, acceptInterrupt } = createTWI();
      cpu.writeData(TWCR, TWINT | TWSTA | TWEN | TWIE);
      runBusOperation();
      expect(cpu.data[TWCR] & TWINT).toEqual(TWINT);

      cpu.writeData(TWCR, TWINT | TWSTO | TWEN | TWIE);
      runBusOperation();

      expect(cpu.data[TWCR]).toEqual(TWEN | TWIE);
      expect(cpu.data[TWSR] & 0xf8).toEqual(0xf8);
      acceptInterrupt();
      expect(cpu.pc).toEqual(0);
    });

    it('TWINT를 지우지 않고 ISR에서 돌아오면 다시 진입한다', () => {
      const { cpu, twi, acceptInterrupt } = createTWI();
      cpu.writeData(TWCR, TWIE);
      twi.completeStart();

      acceptInterrupt();
      expect(cpu.pc).toEqual(TWI_VECTOR);
      acceptInterrupt();
      expect(cpu.pc).toEqual(TWI_VECTOR);
      expect(cpu.data[TWCR] & TWINT).toEqual(TWINT);
    });

    it('TWINT에 1을 쓰면 플래그와 대기 중인 인터럽트를 지운다', () => {
      const { cpu, twi, acceptInterrupt } = createTWI();
      cpu.writeData(TWCR, TWIE);
      twi.completeStart();

      cpu.writeData(TWCR, TWINT | TWEN | TWIE);

      expect(cpu.data[TWCR] & TWINT).toEqual(0);
      acceptInterrupt();
      expect(cpu.pc).toEqual(0);
    });

    it('TWINT에 0을 쓰면 플래그를 유지하고, TWIE를 켜면 인터럽트가 발생한다', () => {
      const { cpu, twi, acceptInterrupt } = createTWI();
      twi.completeStart();

      cpu.writeData(TWCR, TWEN | TWIE);

      expect(cpu.data[TWCR]).toEqual(TWINT | TWEN | TWIE);
      acceptInterrupt();
      expect(cpu.pc).toEqual(TWI_VECTOR);
    });

    it('TWIE를 끄면 대기 중인 인터럽트를 취소하고 TWINT는 유지한다', () => {
      const { cpu, twi, acceptInterrupt } = createTWI();
      cpu.writeData(TWCR, TWIE);
      twi.completeStart();

      cpu.writeData(TWCR, TWEN);

      expect(cpu.data[TWCR]).toEqual(TWINT | TWEN);
      acceptInterrupt();
      expect(cpu.pc).toEqual(0);
    });

    it('TWEN 없이 TWINT를 써도 지운 플래그가 되살아나지 않는다', () => {
      const { cpu, twi, acceptInterrupt } = createTWI();
      twi.completeStart();

      cpu.writeData(TWCR, TWINT | TWIE);

      expect(cpu.data[TWCR]).toEqual(TWIE);
      acceptInterrupt();
      expect(cpu.pc).toEqual(0);
    });

    // 데이터시트 표 22-2: TWSTA와 TWSTO를 함께 쓰면 STOP을 보낸 뒤 START를 보내고 TWSTO를 지운다.
    it('TWSTA와 TWSTO를 함께 쓰면 STOP 뒤 START를 보낸다', () => {
      const { cpu, twi, runBusOperation } = createTWI();
      const stop = vi.spyOn(twi.eventHandler, 'stop');
      const start = vi.spyOn(twi.eventHandler, 'start');
      cpu.writeData(TWCR, TWINT | TWSTA | TWEN);
      runBusOperation();
      start.mockClear();

      cpu.writeData(TWCR, TWINT | TWSTA | TWSTO | TWEN);
      runBusOperation();

      expect(stop).toHaveBeenCalledTimes(1);
      expect(start).toHaveBeenCalledExactlyOnceWith(false);
      expect(stop.mock.invocationCallOrder[0]).toBeLessThan(start.mock.invocationCallOrder[0]);
      expect(cpu.data[TWCR] & (TWINT | TWSTO)).toEqual(TWINT);
      expect(cpu.data[TWSR] & 0xf8).toEqual(0x08);
    });

    it('버스 동작 중에 TWINT를 다시 써도 플래그가 서지 않는다', () => {
      const { cpu, twi, runBusOperation } = createTWI();
      twi.eventHandler.start = vi.fn(); // 완료를 알리지 않아 동작 중 상태가 유지된다
      cpu.writeData(TWCR, TWINT | TWSTA | TWEN);
      runBusOperation();

      cpu.writeData(TWCR, TWINT | TWEN);

      expect(cpu.data[TWCR]).toEqual(TWEN);
    });
  });

  // 데이터시트 22.7.1: TWDR은 TWINT가 1일 때만 써야 한다. 아니면 쓰기는 버려지고 TWWC가 선다.
  // 22.9.2 Bit 3: TWWC는 TWINT가 1일 때 TWDR을 쓰면 지워진다. TWWC와 bit 1은 읽기 전용이다.
  describe('TWDR 쓰기와 TWWC', () => {
    it('TWINT가 0일 때 TWDR에 쓴 값은 버려지고 TWWC가 선다', () => {
      const cpu = new CPU(new Uint16Array(1024));
      new AVRTWI(cpu, twiConfig, FREQ_16MHZ);
      const before = cpu.data[TWDR];

      cpu.writeData(TWDR, 0x55);

      expect(cpu.data[TWDR]).toEqual(before);
      expect(cpu.data[TWCR]).toEqual(TWWC);
    });

    it('TWINT가 1일 때 TWDR에 쓰면 저장하고 TWWC를 지운다', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const twi = new AVRTWI(cpu, twiConfig, FREQ_16MHZ);
      cpu.writeData(TWDR, 0x55);
      twi.completeStart();

      cpu.writeData(TWDR, 0x66);

      expect(cpu.data[TWDR]).toEqual(0x66);
      expect(cpu.data[TWCR]).toEqual(TWINT);
    });

    it('TWCR 쓰기는 TWWC를 세우거나 지우지 못한다', () => {
      const cpu = new CPU(new Uint16Array(1024));
      new AVRTWI(cpu, twiConfig, FREQ_16MHZ);
      cpu.writeData(TWCR, TWWC);
      expect(cpu.data[TWCR]).toEqual(0);

      cpu.writeData(TWDR, 0x55);
      cpu.writeData(TWCR, TWEN);

      expect(cpu.data[TWCR]).toEqual(TWEN | TWWC);
    });

    it('TWCR의 예약 비트 1은 0으로 읽힌다', () => {
      const cpu = new CPU(new Uint16Array(1024));
      new AVRTWI(cpu, twiConfig, FREQ_16MHZ);

      cpu.writeData(TWCR, 0x02);

      expect(cpu.data[TWCR]).toEqual(0);
    });
  });

  // 데이터시트 22.9.2 Bit 2: TWEN을 끄면 진행 중인 동작과 상관없이 모든 전송이 끝난다.
  describe('TWEN 끄기', () => {
    function createSilentTWI() {
      const cpu = new CPU(new Uint16Array(1024));
      const twi = new AVRTWI(cpu, twiConfig, FREQ_16MHZ);
      // 완료를 알리지 않아 동작 중 상태가 유지된다.
      const handler = {
        start: vi.fn(),
        stop: vi.fn(),
        connectToSlave: vi.fn(),
        writeByte: vi.fn(),
        readByte: vi.fn(),
      };
      twi.eventHandler = handler;
      const runBusOperation = () => {
        cpu.cycles++;
        cpu.tick();
      };
      return { cpu, twi, handler, runBusOperation };
    }

    it.each([
      ['completeStart', (twi: AVRTWI) => twi.completeStart()],
      ['completeStop', (twi: AVRTWI) => twi.completeStop()],
      ['completeConnect', (twi: AVRTWI) => twi.completeConnect(true)],
      ['completeWrite', (twi: AVRTWI) => twi.completeWrite(true)],
      ['completeRead', (twi: AVRTWI) => twi.completeRead(0x12)],
    ])('끊긴 동작에 늦게 온 %s는 레지스터를 바꾸지 않는다', (_name, complete) => {
      const { cpu, twi, runBusOperation } = createSilentTWI();
      cpu.writeData(TWCR, TWINT | TWSTA | TWEN);
      runBusOperation();
      // completeStop이 적용되면 TWSTO가 지워지도록 TWSTA와 TWSTO를 남긴다.
      cpu.writeData(TWCR, TWSTA | TWSTO);
      const before = [cpu.data[TWCR], cpu.data[TWSR], cpu.data[TWDR]];

      complete(twi);

      expect([cpu.data[TWCR], cpu.data[TWSR], cpu.data[TWDR]]).toEqual(before);
    });

    it('TWCR을 쓰고 동작을 시작하기 전에 TWEN을 끄면 시작하지 않는다', () => {
      const { cpu, handler, runBusOperation } = createSilentTWI();
      cpu.writeData(TWCR, TWINT | TWSTA | TWEN);

      cpu.writeData(TWCR, 0);
      cpu.writeData(TWCR, TWEN);
      runBusOperation();

      expect(handler.start).not.toHaveBeenCalled();
    });

    it('에뮬레이터 정책: START 뒤에 TWEN을 끄면 상태가 0xF8이 되고 새 START는 repeated가 아니다', () => {
      const { cpu, twi, handler, runBusOperation } = createSilentTWI();
      cpu.writeData(TWCR, TWINT | TWSTA | TWEN);
      runBusOperation();
      twi.completeStart();

      cpu.writeData(TWCR, 0);
      expect(cpu.data[TWSR] & 0xf8).toEqual(0xf8);
      cpu.writeData(TWCR, TWINT | TWSTA | TWEN);
      runBusOperation();

      expect(handler.start).toHaveBeenLastCalledWith(false);
      twi.completeStart();
      expect(cpu.data[TWSR] & 0xf8).toEqual(0x08);
    });

    it('에뮬레이터 정책: TWEN을 끄는 쓰기는 TWINT·TWSTA·TWSTO를 따로 지우지 않는다', () => {
      const { cpu, twi } = createSilentTWI();
      cpu.writeData(TWCR, TWEN);
      twi.completeStart();

      cpu.writeData(TWCR, TWSTA | TWSTO);

      expect(cpu.data[TWCR]).toEqual(TWINT | TWSTA | TWSTO);
    });

    it('동작 중에 CPU를 리셋하면 늦게 온 완료를 무시한다', () => {
      const { cpu, twi, runBusOperation } = createSilentTWI();
      cpu.writeData(TWCR, TWINT | TWSTA | TWEN);
      runBusOperation();

      cpu.reset();
      twi.completeStart();

      expect(cpu.data[TWCR]).toEqual(0);
      expect(cpu.data[TWSR]).toEqual(0xf8);
    });
  });

  // 데이터시트 22.9.4~22.9.6의 레지스터 표: TWDR 초기값은 0xFF, TWAR는 0xFE다. TWAMR bit 0은 읽기 전용이다.
  describe('TWDR·TWAR·TWAMR', () => {
    const initialValues = (cpu: CPU) => [cpu.data[TWDR], cpu.data[TWAR], cpu.data[TWAMR]];

    it('생성 직후 TWDR은 0xff, TWAR는 0xfe, TWAMR은 0이다', () => {
      const cpu = new CPU(new Uint16Array(1024));

      new AVRTWI(cpu, twiConfig, FREQ_16MHZ);

      expect(initialValues(cpu)).toEqual([0xff, 0xfe, 0]);
    });

    it.each([
      ['있는', true],
      ['없는', false],
    ])('리셋 컨트롤러가 %s 칩도 리셋하면 초기값으로 돌아간다', (_name, withController) => {
      const cpu = new CPU(new Uint16Array(1024));
      if (withController) {
        new AVRResetController(cpu, atmega328p.cpu.reset);
      }
      const twi = new AVRTWI(cpu, twiConfig, FREQ_16MHZ);
      twi.completeStart();
      cpu.writeData(TWDR, 0x12);
      cpu.writeData(TWAR, 0x34);
      cpu.writeData(TWAMR, 0x56);

      cpu.reset();

      expect(initialValues(cpu)).toEqual([0xff, 0xfe, 0]);
    });

    it('TWAMR bit 0은 0으로 읽힌다', () => {
      const cpu = new CPU(new Uint16Array(1024));
      new AVRTWI(cpu, twiConfig, FREQ_16MHZ);

      cpu.writeData(TWAMR, 0xff);

      expect(cpu.data[TWAMR]).toEqual(0xfe);
    });
  });

  // 데이터시트 22.7.5: TWINT가 서 있지 않으면 TWSR은 0xF8이다.
  describe('TWINT가 0인 동안의 TWSR', () => {
    function startedTWI() {
      const cpu = new CPU(new Uint16Array(1024));
      const twi = new AVRTWI(cpu, twiConfig, FREQ_16MHZ);
      const handler = {
        start: vi.fn(),
        stop: vi.fn(),
        connectToSlave: vi.fn(),
        writeByte: vi.fn(),
        readByte: vi.fn(),
      };
      twi.eventHandler = handler;
      const runBusOperation = () => {
        cpu.cycles++;
        cpu.tick();
      };
      cpu.writeData(TWSR, 0x01); // 프리스케일러 비트는 상태와 함께 남아야 한다.
      cpu.writeData(TWCR, TWINT | TWSTA | TWEN);
      runBusOperation();
      twi.completeStart();
      return { cpu, twi, handler, runBusOperation };
    }

    it('TWINT를 지우면 다음 동작이 끝날 때까지 0xf8이고 프리스케일러는 남는다', () => {
      const { cpu, twi, runBusOperation } = startedTWI();
      expect(cpu.data[TWSR]).toEqual(0x08 | 0x01);
      cpu.writeData(TWDR, 0x80);

      cpu.writeData(TWCR, TWINT | TWEN);

      expect(cpu.data[TWSR]).toEqual(0xf8 | 0x01);
      runBusOperation();
      expect(cpu.data[TWSR]).toEqual(0xf8 | 0x01);
      twi.completeConnect(true);
      expect(cpu.data[TWSR]).toEqual(0x18 | 0x01);
    });

    it('TWINT를 지우지 않는 TWCR 쓰기는 상태를 유지한다', () => {
      const { cpu } = startedTWI();

      cpu.writeData(TWCR, TWEN | TWIE);

      expect(cpu.data[TWSR] & 0xf8).toEqual(0x08);
    });

    it('상태가 가려져도 다음 동작은 마지막 상태를 따른다', () => {
      const { cpu, twi, handler, runBusOperation } = startedTWI();
      cpu.writeData(TWDR, 0x80);
      cpu.writeData(TWCR, TWINT | TWEN);
      runBusOperation();
      expect(handler.connectToSlave).toHaveBeenCalledWith(0x40, true);
      twi.completeConnect(true);
      cpu.writeData(TWDR, 0x55);
      cpu.writeData(TWCR, TWINT | TWEN);
      runBusOperation();
      expect(handler.writeByte).toHaveBeenCalledWith(0x55);
      twi.completeWrite(true);

      cpu.writeData(TWCR, TWINT | TWSTA | TWEN);
      runBusOperation();

      expect(handler.start).toHaveBeenLastCalledWith(true);
      twi.completeStart();
      expect(cpu.data[TWSR] & 0xf8).toEqual(0x10);
    });
  });

  // 데이터시트 22.9.3 TWSR: TWS7:3은 읽기 전용 상태 비트이고 TWPS1:0만 쓸 수 있다.
  describe('TWSR 쓰기', () => {
    it('TWSR 쓰기는 TWPS1:0만 바꾸고 상태 비트를 유지한다', () => {
      const cpu = new CPU(new Uint16Array(1024));
      new AVRTWI(cpu, twiConfig, FREQ_16MHZ);

      cpu.writeData(TWSR, 0xff);
      expect(cpu.data[TWSR]).toEqual(0xf8 | 0x03);
      cpu.writeData(TWSR, 0);
      expect(cpu.data[TWSR]).toEqual(0xf8);
    });

    it('TWSR에 0을 쓴 뒤의 첫 START는 상태 0x08을 보고한다', () => {
      const cpu = new CPU(new Uint16Array(1024));
      new AVRTWI(cpu, twiConfig, FREQ_16MHZ);
      cpu.writeData(TWSR, 0); // 프리스케일러 1로 초기화하는 흔한 코드

      cpu.writeData(TWCR, TWINT | TWSTA | TWEN);
      cpu.cycles++;
      cpu.tick();

      expect(cpu.data[TWSR] & 0xf8).toEqual(0x08);
    });
  });
});
