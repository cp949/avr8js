// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * Vitest의 Node 환경에서 SPI 슬레이브 전송과 SS 핀에 의한 모드 전환을 검증한다.
 * SS, SPIF와 호스트 전송 규칙은 docs/design/06-serial-and-external-interrupt.md에 있다.
 */

import { describe, expect, it, vi } from 'vitest';
import { atmega2560 } from '../chips/atmega2560';
import { atmega328p } from '../chips/atmega328p';
import { CPU } from '../cpu/cpu';
import { AVRIOPort } from './gpio';
import { AVRSPI } from './spi';

const { spi: spiConfig } = atmega328p;

const FREQ_16MHZ = 16e6;

// CPU registers
const SREG = 95;

// SPI Registers
const SPCR = 0x4c;
const SPSR = 0x4d;
const SPDR = 0x4e;

// Register bit names
// 데이터시트 19.5.1 SPCR: CPOL은 bit3, CPHA는 bit2다. SPI 모드 번호는 (CPOL << 1) | CPHA다.
const MSTR = 0x10;
const SPE = 0x40;
const SPIE = 0x80;
const WCOL = 0x40;
const SPIF = 0x80;

describe('SPI', () => {
  // 19.2, 19.3: 슬레이브는 SS가 low인 동안 외부 마스터와 시프트 레지스터를 맞바꾼다.
  // 마스터의 SS 입력이 low가 되면 모드 오류로 슬레이브가 된다. 328P의 SS는 PB2다.
  describe('슬레이브 전송과 SS', () => {
    const PINB = 0x23;
    const DDRB = 0x24;
    const PORTB = 0x25;
    const SS = 2;
    const SPI_VECTOR = 0x22;

    /** 포트 B를 먼저 만든 328P SPI. SS는 입력이고 호스트가 구동하지 않아 low다. */
    function createSlave(spcr = SPE) {
      const cpu = new CPU(new Uint16Array(1024));
      const portB = new AVRIOPort(cpu, atmega328p.ports.portB);
      const spi = new AVRSPI(cpu, spiConfig, FREQ_16MHZ);
      cpu.writeData(SPCR, spcr);
      return { cpu, portB, spi };
    }

    /** SS를 high로 두고 마스터로 켠다. */
    function createMaster(spcr = SPE | MSTR) {
      const slave = createSlave(0);
      slave.portB.setPin(SS, true);
      slave.cpu.writeData(SPCR, spcr);
      return slave;
    }

    it.each(['리셋', 'SS 모드 오류'])(
      '%s 뒤에 이전 마스터 전송의 응답이 와도 새 전송을 끝내지 않는다',
      (cause) => {
        const { cpu, portB, spi } = createMaster();
        const replies: (() => void)[] = [];
        spi.onMasterTransfer = (value, complete) => replies.push(() => complete(value | 0x80));

        cpu.writeData(SPDR, 0x11);
        if (cause === '리셋') {
          cpu.reset();
        } else {
          portB.setPin(SS, false);
          cpu.readData(SPSR);
          cpu.readData(SPDR);
          portB.setPin(SS, true);
        }
        cpu.writeData(SPCR, SPE | MSTR);
        cpu.writeData(SPDR, 0x22);
        expect(replies).toHaveLength(2);

        replies[0]();
        expect([cpu.data[SPSR], cpu.data[SPDR]]).toEqual([0, 0]);
        cpu.writeData(SPDR, 0x33);
        expect(cpu.data[SPSR]).toBe(WCOL);

        replies[1]();
        expect([cpu.data[SPSR], cpu.data[SPDR]]).toEqual([SPIF | WCOL, 0xa2]);
      },
    );

    it('마스터 전송 전용 완료는 한 번만 반영하고 SPIF 감시자가 다음 전송을 시작할 수 있다', () => {
      const { cpu, spi } = createMaster();
      const onByte = vi.fn();
      spi.onByte = onByte;
      const replies: ((received: number) => void)[] = [];
      spi.onMasterTransfer = (_value, complete) => replies.push(complete);

      const received: number[] = [];
      cpu.watchInterruptFlag(SPSR, SPIF, () => {
        cpu.readData(SPSR);
        received.push(cpu.readData(SPDR));
        if (received.length === 1) {
          cpu.writeData(SPDR, 0x22);
          replies[0](0xff);
        }
      });

      cpu.writeData(SPDR, 0x11);
      expect(replies).toHaveLength(1);
      replies[0](0x91);
      expect(replies).toHaveLength(2);
      expect([cpu.data[SPSR], cpu.data[SPDR]]).toEqual([0, 0x91]);
      replies[1](0xa2);
      replies[1](0xff);
      expect(received).toEqual([0x91, 0xa2]);
      expect(cpu.data[SPDR]).toBe(0xa2);
      expect(onByte).not.toHaveBeenCalled();
    });

    it('MSTR=0이면 SPDR 쓰기가 onByte를 부르지 않는다', () => {
      const { cpu, spi } = createSlave();
      spi.onByte = vi.fn();

      cpu.writeData(SPDR, 0x5a);

      expect(spi.onByte).not.toHaveBeenCalled();
    });

    it('slaveTransfer는 SPDR에 쓴 바이트를 돌려주고 받은 바이트를 SPDR 읽기와 SPIF로 알린다', () => {
      const { cpu, spi } = createSlave(SPE | SPIE);
      cpu.writeData(SPDR, 0x5a);

      expect(spi.slaveTransfer(0x33)).toBe(0x5a);
      expect(cpu.readData(SPSR)).toBe(SPIF);
      expect(cpu.readData(SPDR)).toBe(0x33);
      expect(cpu.data[SPSR]).toBe(0);

      spi.slaveTransfer(0x34);
      cpu.data[SREG] = 0x80;
      cpu.tick();
      expect(cpu.pc).toBe(SPI_VECTOR);
    });

    it('SPDR을 다시 쓰지 않으면 다음 전송은 받은 바이트를 내보낸다', () => {
      const { cpu, spi } = createSlave();
      cpu.writeData(SPDR, 0x5a);
      spi.slaveTransfer(0x33);

      expect(spi.slaveTransfer(0x44)).toBe(0x33);
    });

    it('SPDR을 읽지 않고 두 번 받으면 SPDR은 두 번째 바이트다', () => {
      const { cpu, spi } = createSlave();

      spi.slaveTransfer(0x33);
      spi.slaveTransfer(0x44);

      expect(cpu.readData(SPDR)).toBe(0x44);
    });

    it.each([
      {
        label: 'SS가 high',
        block: ({ portB }: ReturnType<typeof createSlave>) => portB.setPin(SS, true),
        restore: ({ portB }: ReturnType<typeof createSlave>) => portB.setPin(SS, false),
        shift: 0x5a,
      },
      {
        label: 'SPE=0',
        block: ({ cpu }: ReturnType<typeof createSlave>) => cpu.writeData(SPCR, 0),
        restore: ({ cpu }: ReturnType<typeof createSlave>) => cpu.writeData(SPCR, SPE),
        shift: 0x5a,
      },
      {
        label: 'MSTR=1',
        block: ({ cpu }: ReturnType<typeof createSlave>) => {
          cpu.writeData(DDRB, 1 << SS); // SS 출력이라 모드 오류가 없다.
          cpu.writeData(SPCR, SPE | MSTR);
        },
        restore: ({ cpu }: ReturnType<typeof createSlave>) => cpu.writeData(SPCR, SPE),
        shift: 0x5a,
      },
      {
        label: '마스터 전송 중',
        block: ({ cpu, spi }: ReturnType<typeof createSlave>) => {
          spi.onByte = vi.fn();
          cpu.writeData(DDRB, 1 << SS);
          cpu.writeData(SPCR, SPE | MSTR);
          cpu.writeData(SPDR, 0x5a);
          cpu.writeData(SPCR, SPE);
        },
        restore: ({ spi }: ReturnType<typeof createSlave>) => spi.completeTransfer(0x77),
        shift: 0x77,
      },
    ])(
      '에뮬레이터 정책: $label 조건에서 slaveTransfer는 0xFF이고 SPIF·SPDR·송신 시프트가 그대로다',
      ({ block, restore, shift }) => {
        const slave = createSlave();
        const { cpu, spi } = slave;
        cpu.writeData(SPDR, 0x5a);
        block(slave);

        expect([spi.slaveTransfer(0x33), cpu.data[SPSR] & SPIF, cpu.data[SPDR]]).toEqual([
          0xff, 0, 0,
        ]);

        restore(slave);
        expect(spi.slaveTransfer(0x44)).toBe(shift);
      },
    );

    it('에뮬레이터 정책: SPE=0에서 쓴 SPDR은 전송을 시작하지 않고 읽히지 않으며 SPE를 켠 뒤 슬레이브 전송에서 나간다', () => {
      const { cpu, spi } = createSlave(MSTR);
      spi.onByte = vi.fn();
      cpu.writeData(DDRB, 1 << SS);

      cpu.writeData(SPDR, 0x5a);
      expect(spi.onByte).not.toHaveBeenCalled();
      expect(cpu.readData(SPDR)).toBe(0);

      cpu.writeData(SPCR, SPE);
      expect(spi.slaveTransfer(0x33)).toBe(0x5a);
    });

    it('slaveSelect가 없으면 SS와 상관없이 전송한다', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const portB = new AVRIOPort(cpu, atmega328p.ports.portB);
      const spi = new AVRSPI(cpu, { ...spiConfig, slaveSelect: undefined }, FREQ_16MHZ);
      cpu.writeData(SPCR, SPE);
      cpu.writeData(SPDR, 0x5a);

      portB.setPin(SS, true);

      expect(spi.slaveTransfer(0x33)).toBe(0x5a);
    });

    it('포트를 AVRSPI보다 나중에 만들어도 SS high가 전송을 막는다', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const spi = new AVRSPI(cpu, spiConfig, FREQ_16MHZ);
      const portB = new AVRIOPort(cpu, atmega328p.ports.portB);
      cpu.writeData(SPCR, SPE);

      portB.setPin(SS, true);
      expect(spi.slaveTransfer(0x33)).toBe(0xff);
      portB.setPin(SS, false);
      expect(spi.slaveTransfer(0x33)).toBe(0);
    });

    it('마스터의 SS 입력이 low가 되면 MSTR을 지우고 SPIF로 인터럽트에 들어간다', () => {
      const { cpu, portB, spi } = createMaster(SPE | MSTR | SPIE);
      cpu.data[SREG] = 0x80;

      portB.setPin(SS, false);

      expect([spi.isMaster, cpu.data[SPSR] & SPIF]).toEqual([false, SPIF]);
      cpu.tick();
      expect(cpu.pc).toBe(SPI_VECTOR);
    });

    it('SS가 출력이면 PORT로 low를 내도 MSTR이 남는다', () => {
      const { cpu, spi } = createSlave(0);
      cpu.writeData(PORTB, 1 << SS);
      cpu.writeData(DDRB, 1 << SS);
      cpu.writeData(SPCR, SPE | MSTR);

      cpu.writeData(PORTB, 0);

      expect(cpu.data[PINB] & (1 << SS)).toBe(0);
      expect([spi.isMaster, cpu.data[SPSR] & SPIF]).toEqual([true, 0]);
    });

    it('SS 입력이 low인 채 MSTR=1을 쓰면 그 쓰기 뒤 MSTR=0, SPIF=1이다', () => {
      const { cpu, spi } = createSlave(0);

      cpu.writeData(SPCR, SPE | MSTR);

      expect([spi.isMaster, cpu.data[SPSR] & SPIF]).toEqual([false, SPIF]);
    });

    // 19.3.2: 마스터는 SS 입력을 high로 유지해야 한다. 내부 풀업이 그 조건을 채운다.
    it('에뮬레이터 정책: 호스트가 구동하지 않은 풀업 입력 SS는 high로 보고 MSTR을 남긴다', () => {
      const { cpu, spi } = createSlave(0);
      cpu.writeData(PORTB, 1 << SS);

      cpu.writeData(SPCR, SPE | MSTR);

      expect([spi.isMaster, cpu.data[SPSR] & SPIF]).toEqual([true, 0]);
    });

    it('풀업 입력 SS를 호스트가 처음 low로 구동하면 MSTR을 지우고 SPIF를 세운다', () => {
      const { cpu, portB, spi } = createSlave(0);
      cpu.writeData(PORTB, 1 << SS);
      cpu.writeData(SPCR, SPE | MSTR);

      portB.setPin(SS, false);

      expect([spi.isMaster, cpu.data[SPSR] & SPIF]).toEqual([false, SPIF]);
    });

    it('풀업 입력 SS를 호스트가 low로 구동한 뒤 MSTR=1을 쓰면 모드 오류다', () => {
      const { cpu, portB, spi } = createSlave(0);
      cpu.writeData(PORTB, 1 << SS);
      portB.setPin(SS, false);

      cpu.writeData(SPCR, SPE | MSTR);

      expect([spi.isMaster, cpu.data[SPSR] & SPIF]).toEqual([false, SPIF]);
    });

    it('에뮬레이터 정책: SPE=0이면 SS 하강이 MSTR을 지우지 않는다', () => {
      const { portB, spi } = createMaster(MSTR);

      portB.setPin(SS, false);

      expect(spi.isMaster).toBe(true);
    });

    it('에뮬레이터 정책: 전송 중 모드 오류는 전송을 끝내고 앞 전송의 완료 시각에 새 전송을 끝내지 않는다', () => {
      const { cpu, portB } = createMaster();
      cpu.writeData(SPDR, 0x12); // 4분주라 32사이클 뒤에 끝난다.
      cpu.cycles = 10;
      portB.setPin(SS, false);
      cpu.readData(SPSR);
      cpu.readData(SPDR);
      expect(cpu.data[SPSR] & SPIF).toBe(0);

      portB.setPin(SS, true);
      cpu.writeData(SPCR, SPE | MSTR);
      cpu.writeData(SPDR, 0x34);
      cpu.cycles = 32;
      cpu.tick();
      expect(cpu.data[SPSR] & SPIF).toBe(0);

      cpu.cycles = 42;
      cpu.tick();
      expect(cpu.data[SPSR] & SPIF).toBe(SPIF);
    });

    it('에뮬레이터 정책: 모드 오류로 끝난 전송은 완료 시각에 SPDR과 SPIF를 바꾸지 않는다', () => {
      const { cpu, portB, spi } = createMaster();
      spi.onTransfer = () => 0x77;
      cpu.writeData(SPDR, 0x12); // 4분주라 32사이클 뒤에 끝난다.
      cpu.cycles = 10;
      portB.setPin(SS, false);
      cpu.readData(SPSR);
      cpu.readData(SPDR);

      cpu.cycles = 32;
      cpu.tick();

      expect([cpu.data[SPSR] & SPIF, cpu.data[SPDR]]).toEqual([0, 0]);
    });

    it('onByte 안에서 모드 오류가 나면 돌아온 뒤의 SPDR 쓰기는 WCOL도 새 전송도 만들지 않는다', () => {
      const { cpu, portB, spi } = createMaster();
      const onByte = vi.fn(() => portB.setPin(SS, false));
      spi.onByte = onByte;

      cpu.writeData(SPDR, 0x12);
      cpu.writeData(SPDR, 0x34);

      expect([spi.isMaster, cpu.data[SPSR] & WCOL]).toEqual([false, 0]);
      expect(onByte).toHaveBeenCalledTimes(1);
    });

    it('slaveTransfer가 세운 SPIF의 감시자가 cpu.reset()을 부르면 리셋 상태가 남는다', () => {
      const { cpu, spi } = createSlave();
      cpu.writeData(SPDR, 0x5a);
      cpu.watchInterruptFlag(SPSR, SPIF, () => cpu.reset());

      expect(spi.slaveTransfer(0x33)).toBe(0x5a);

      expect([cpu.data[SPCR], cpu.data[SPSR], cpu.data[SPDR]]).toEqual([0, 0, 0]);
      cpu.writeData(SPCR, SPE);
      expect(spi.slaveTransfer(0x44)).toBe(0);
    });

    it('모드 오류의 SPIF 감시자가 MSTR을 다시 쓰면 SS가 low인 동안 다시 지워진다', () => {
      const { cpu, portB, spi } = createMaster();
      const rewrite = vi.fn(() => cpu.writeData(SPCR, SPE | MSTR));
      cpu.watchInterruptFlag(SPSR, SPIF, rewrite);

      portB.setPin(SS, false);

      expect(rewrite).toHaveBeenCalledTimes(1);
      expect([spi.isMaster, cpu.data[SPSR] & SPIF]).toEqual([false, SPIF]);
    });

    // 328P 14.3.1, 2560 Table 13-6
    it('칩 묶음의 SS는 328P PB2, 2560 PB0이다', () => {
      expect(atmega328p.spi.slaveSelect).toEqual({ port: 0x25, pin: 2 });
      expect(atmega2560.spi.slaveSelect).toEqual({ port: 0x25, pin: 0 });
    });
  });
});
