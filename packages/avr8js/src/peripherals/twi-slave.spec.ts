// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * Vitest의 Node 환경에서 외부 마스터가 AVR의 TWI 슬레이브에 거는 전송을 검증한다.
 * 상태 코드와 SCL 해제 규칙은 docs/design/06-serial-and-external-interrupt.md에 있다.
 */

import { describe, expect, it, vi } from 'vitest';
import { atmega328p } from '../chips/atmega328p';
import { CPU } from '../cpu/cpu';
import { AVRTWI } from './twi';

const { twi: twiConfig } = atmega328p;
const FREQ_16MHZ = 16e6;

// 상태와 주소 비교에 쓰는 328P 레지스터 주소는 칩 설정과 독립적으로 고정한다.
const TWSR = 0xb9;
const TWAR = 0xba;
const TWDR = 0xbb;
const TWCR = 0xbc;
const TWAMR = 0xbd;

const TWIE = 1;
const TWEN = 4;
const TWSTO = 0x10;
const TWSTA = 0x20;
const TWEA = 0x40;
const TWINT = 0x80;
const SREG = 95;

describe('TWI', () => {
  // 데이터시트 22.7.3·22.7.4, Table 22-4·22-5: 외부 마스터가 이 AVR을 지정해 바이트를 주고받는다.
  // 호스트는 bus* 메서드로 외부 마스터를 흉내 낸다. 규칙은 docs/design/06-serial-and-external-interrupt.md "TWI"에 있다.
  describe('슬레이브', () => {
    /** TWAR=0xA0(주소 0x50)이고 TWCR에 `twcr`을 쓴 328P TWI. 외부 슬레이브는 완료를 알리지 않는다. */
    function createSlave(twcr = TWEA | TWEN) {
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
      const released = vi.fn();
      twi.onSclReleased = released;
      cpu.writeData(TWAR, 0xa0);
      cpu.writeData(TWCR, twcr);
      // 펌웨어가 TWINT에 1을 써서 지운다. 해제 알림은 1사이클 뒤의 tick()에서 온다.
      const release = (bits = TWEA | TWEN) => {
        cpu.writeData(TWCR, TWINT | bits);
        cpu.cycles++;
        cpu.tick();
      };
      const status = () => cpu.data[TWSR] & 0xf8;
      const flag = () => cpu.data[TWCR] & TWINT;
      return { cpu, twi, handler, released, release, status, flag };
    }

    describe('주소 판정', () => {
      it('자기 주소 SLA+W에 ACK하면 0x60, TWINT=1이고 TWDR은 주소 바이트다', () => {
        const { cpu, twi, status, flag } = createSlave();

        expect(twi.busStart()).toBe(true);
        expect(twi.busAddress(0x50, false)).toBe('ack');

        expect(status()).toBe(0x60);
        expect(flag()).toBe(TWINT);
        expect(cpu.data[TWDR]).toBe(0xa0);
      });

      it('자기 주소 SLA+R은 0xA8이고 TWDR은 0xa1이다', () => {
        const { cpu, twi, status } = createSlave();

        expect(twi.busAddress(0x50, true)).toBe('ack');

        expect(status()).toBe(0xa8);
        expect(cpu.data[TWDR]).toBe(0xa1);
      });

      it('TWAMR=0x02이면 0x51은 일치하고 0x52는 일치하지 않는다', () => {
        const { cpu, twi, status } = createSlave();
        cpu.writeData(TWAMR, 0x02);

        expect(twi.busAddress(0x52, false)).toBe('nack');
        expect(twi.busAddress(0x51, false)).toBe('ack');
        expect(status()).toBe(0x60);
      });

      it.each([
        ['TWEA=0', TWEN, 0x50],
        ['TWEN=0', TWEA, 0x50],
        ['다른 주소', TWEA | TWEN, 0x51],
      ])('%s이면 주소에 응답하지 않고 TWINT가 서지 않는다', (_name, twcr, address) => {
        const { twi, flag } = createSlave(twcr);

        expect(twi.busAddress(address, false)).toBe('nack');
        expect(flag()).toBe(0);
      });

      it('일반 호출은 TWGCE=0이면 무시하고 TWGCE=1이면 0x70, TWDR 0이다', () => {
        const { cpu, twi, status } = createSlave();
        expect(twi.busAddress(0, false)).toBe('nack');

        cpu.writeData(TWAR, 0xa1);
        expect(twi.busAddress(0, false)).toBe('ack');

        expect(status()).toBe(0x70);
        expect(cpu.data[TWDR]).toBe(0);
      });

      it('에뮬레이터 정책: 일반 호출 주소에 Read 비트가 붙으면 TWGCE=1이어도 응답하지 않는다', () => {
        const { cpu, twi, flag } = createSlave();
        cpu.writeData(TWAR, 0xa1);

        expect(twi.busAddress(0, true)).toBe('nack');
        expect(flag()).toBe(0);
      });

      it('에뮬레이터 정책: TWAMR=0xFE로 모든 주소를 받아도 주소 0은 TWGCE=0이면 응답하지 않는다', () => {
        const { cpu, twi } = createSlave();
        cpu.writeData(TWAMR, 0xfe);

        expect(twi.busAddress(0, false)).toBe('nack');
        expect(twi.busAddress(0x33, false)).toBe('ack');
      });
    });

    describe('슬레이브 수신', () => {
      it('데이터 바이트마다 0x80이 서고 STOP의 0xA0을 지우면 미지정으로 돌아간다', () => {
        const { cpu, twi, released, release, status, flag } = createSlave();
        twi.busStart();
        twi.busAddress(0x50, false);
        release();
        expect(released).toHaveBeenCalledTimes(1);

        expect(twi.busWrite(0x12)).toBe('ack');
        expect([status(), cpu.data[TWDR]]).toEqual([0x80, 0x12]);
        release();
        expect(twi.busStop()).toBe(true);
        expect(status()).toBe(0xa0);
        release();

        expect(released).toHaveBeenCalledTimes(3);
        expect(twi.busWrite(0x34)).toBe('nack');
        expect(flag()).toBe(0);
      });

      it('TWEA=0으로 지우면 다음 바이트에 NACK하고 0x88이며, TWEA=1로 지우면 다시 주소를 인식한다', () => {
        const { cpu, twi, release, status } = createSlave();
        twi.busAddress(0x50, false);
        release(TWEN);

        expect(twi.busWrite(0x34)).toBe('nack');
        expect([status(), cpu.data[TWDR]]).toEqual([0x88, 0x34]);
        release();
        twi.busStart();
        expect(twi.busAddress(0x50, false)).toBe('ack');
        expect(status()).toBe(0x60);
      });

      it.each([
        ['TWEA=1', 'ack', TWEA | TWEN, 0x90],
        ['TWEA=0', 'nack', TWEN, 0x98],
      ])('일반 호출 뒤 데이터는 %s이면 %s다', (_name, response, bits, expected) => {
        const { cpu, twi, release, status } = createSlave();
        cpu.writeData(TWAR, 0xa1);
        twi.busAddress(0, false);
        release(bits);

        expect(twi.busWrite(0x56)).toBe(response);
        expect(status()).toBe(expected);
      });

      it('repeated START의 0xA0을 지우기 전에는 주소를 받지 않고, 지운 뒤 SLA+R은 0xA8이다', () => {
        const { twi, release, status } = createSlave();
        twi.busAddress(0x50, false);
        release();

        expect(twi.busStart()).toBe(true);
        expect(status()).toBe(0xa0);
        expect(twi.busAddress(0x50, true)).toBe('busy');
        release();
        expect(twi.busAddress(0x50, true)).toBe('ack');
        expect(status()).toBe(0xa8);
      });

      it('TWINT가 1인 동안 모든 bus 호출은 SCL을 잡은 것으로 답하고 레지스터를 바꾸지 않는다', () => {
        const { cpu, twi } = createSlave();
        twi.busAddress(0x50, false);
        const before = [cpu.data[TWSR], cpu.data[TWDR], cpu.data[TWCR]];

        expect([
          twi.busStart(),
          twi.busAddress(0x50, true),
          twi.busWrite(0x12),
          twi.busRead(true),
          twi.busStop(),
          twi.busError(),
        ]).toEqual([false, 'busy', 'busy', null, false, false]);
        expect([cpu.data[TWSR], cpu.data[TWDR], cpu.data[TWCR]]).toEqual(before);
      });
    });

    describe('슬레이브 송신', () => {
      it('0xA8 뒤 바이트마다 0xB8이 서고 마스터가 NACK하면 0xC0 뒤 미지정이다', () => {
        const { cpu, twi, release, status } = createSlave();
        twi.busAddress(0x50, true);
        cpu.writeData(TWDR, 0x55);
        release();

        expect(twi.busRead(true)).toBe(0x55);
        expect(status()).toBe(0xb8);
        cpu.writeData(TWDR, 0x66);
        release();
        expect(twi.busRead(false)).toBe(0x66);
        expect(status()).toBe(0xc0);
        release();
        expect(twi.busRead(false)).toBe(0xff);
      });

      it('TWEA=0으로 지우면 그 바이트가 마지막이라 0xC8이고 이후 마스터는 0xff를 읽는다', () => {
        const { cpu, twi, release, status } = createSlave();
        twi.busAddress(0x50, true);
        cpu.writeData(TWDR, 0x77);
        release(TWEN);

        expect(twi.busRead(true)).toBe(0x77);
        expect(status()).toBe(0xc8);
        release();
        expect(twi.busRead(true)).toBe(0xff);
      });

      it('에뮬레이터 정책: ST에서 보낼 바이트가 있을 때 STOP은 버스 오류 0x00이다', () => {
        const { twi, release, status } = createSlave();
        twi.busAddress(0x50, true);
        release();

        expect(twi.busStop()).toBe(true);

        expect(status()).toBe(0x00);
      });
    });

    describe('버스 오류와 TWSTO', () => {
      it('버스 오류 0x00을 TWSTO로 지우면 STOP 없이 TWSTO만 지우고 미지정으로 돌아간다', () => {
        const { cpu, twi, handler, release, status, flag } = createSlave();
        twi.busAddress(0x50, false);
        release();

        expect(twi.busError()).toBe(true);
        expect(status()).toBe(0x00);
        release(TWSTO | TWEA | TWEN);

        expect(cpu.data[TWCR] & (TWINT | TWSTO)).toBe(0);
        expect(handler.stop).not.toHaveBeenCalled();
        expect(twi.busWrite(0x12)).toBe('nack');
        expect(flag()).toBe(0);
      });

      it('에뮬레이터 정책: 0x00을 TWSTO 없이 지워도 미지정으로 돌아간다', () => {
        const { twi, release } = createSlave();
        twi.busAddress(0x50, false);
        release();
        twi.busError();

        release();

        expect(twi.busWrite(0x12)).toBe('nack');
      });

      it('수신 중 0x80을 TWSTO로 지우면 STOP을 보내지 않고 미지정으로 돌아간다', () => {
        const { cpu, twi, handler, release } = createSlave();
        twi.busAddress(0x50, false);
        release();
        twi.busWrite(0x12);

        release(TWSTO | TWEA | TWEN);

        expect(cpu.data[TWCR] & TWSTO).toBe(0);
        expect(handler.stop).not.toHaveBeenCalled();
        expect(twi.busWrite(0x34)).toBe('nack');
      });

      it('에뮬레이터 정책: 지정되지 않은 TWI도 버스 오류에 0x00과 TWINT를 세운다', () => {
        const { twi, status, flag } = createSlave();

        expect(twi.busError()).toBe(true);

        expect([status(), flag()]).toEqual([0x00, TWINT]);
      });

      it('대기 중 TWSTO를 쓰면 STOP을 보내지 않고 TWSTO만 지운다', () => {
        const { cpu, handler, status, flag } = createSlave();

        cpu.writeData(TWCR, TWINT | TWSTO | TWEN);
        cpu.cycles++;
        cpu.tick();

        expect(handler.stop).not.toHaveBeenCalled();
        expect(cpu.data[TWCR] & TWSTO).toBe(0);
        expect([status(), flag()]).toEqual([0xf8, 0]);
      });
    });

    describe('미지정 슬레이브의 START 요청', () => {
      it('0xC0을 TWSTA로 지우면 onSclReleased 다음에 START를 요청하고 완료 상태는 0x08이다', () => {
        const { twi, handler, released, release, status } = createSlave();
        twi.busAddress(0x50, true);
        release();
        twi.busRead(false);

        release(TWSTA | TWEA | TWEN);

        expect(handler.start).toHaveBeenCalledExactlyOnceWith(false);
        expect(released.mock.invocationCallOrder[1]).toBeLessThan(
          handler.start.mock.invocationCallOrder[0],
        );
        twi.completeStart();
        expect(status()).toBe(0x08);
      });

      it('에뮬레이터 정책: 0x60을 TWSTA로 지우면 START를 요청하지 않고 수신을 이어간다', () => {
        const { twi, handler, release, status } = createSlave();
        twi.busAddress(0x50, false);

        release(TWSTA | TWEA | TWEN);

        expect(handler.start).not.toHaveBeenCalled();
        expect(twi.busWrite(0x12)).toBe('ack');
        expect(status()).toBe(0x80);
      });

      it('에뮬레이터 정책: START를 요청한 TWCR 쓰기부터 START가 끝날 때까지 주소를 받지 않는다', () => {
        const { cpu, twi, handler } = createSlave();

        cpu.writeData(TWCR, TWINT | TWSTA | TWEA | TWEN);
        expect(twi.busAddress(0x50, false)).toBe('busy');
        cpu.cycles++;
        cpu.tick();

        expect(handler.start).toHaveBeenCalledOnce();
        expect(twi.busAddress(0x50, false)).toBe('busy');
      });
    });

    // 해제 알림 안에서 호스트가 TWI를 다시 건드려도 알림 뒤의 START 판정이 지금 상태를 본다.
    describe('onSclReleased 재진입', () => {
      /** 0xC0을 받고 TWSTA로 지울 준비가 된 슬레이브 */
      function lastByteSent() {
        const slave = createSlave();
        slave.twi.busAddress(0x50, true);
        slave.release();
        slave.twi.busRead(false);
        return slave;
      }

      it('알림 안에서 다시 지정되면 요청한 START를 보내지 않고 0x60이다', () => {
        const { twi, handler, release, status } = lastByteSent();
        twi.onSclReleased = () => {
          twi.busStart();
          twi.busAddress(0x50, false);
        };

        release(TWSTA | TWEA | TWEN);

        expect(handler.start).not.toHaveBeenCalled();
        expect(status()).toBe(0x60);
      });

      it('알림 안에서 CPU를 리셋하면 START를 보내지 않고 TWCR 0, TWSR 0xf8이다', () => {
        const { cpu, twi, handler, release } = lastByteSent();
        twi.onSclReleased = () => cpu.reset();

        release(TWSTA | TWEA | TWEN);

        expect(handler.start).not.toHaveBeenCalled();
        expect([cpu.data[TWCR], cpu.data[TWSR]]).toEqual([0, 0xf8]);
      });

      it('알림 안에서 TWEN을 끄면 START를 보내지 않는다', () => {
        const { cpu, twi, handler, release } = lastByteSent();
        twi.onSclReleased = () => cpu.writeData(TWCR, TWSTA);

        release(TWSTA | TWEA | TWEN);

        expect(handler.start).not.toHaveBeenCalled();
        expect(cpu.data[TWCR]).toBe(TWSTA);
      });

      it('알림 안에서 다시 지정하고 지우면 두 번째 알림이 오고 START를 보내지 않는다', () => {
        const { cpu, twi, handler, released, release, status } = lastByteSent();
        twi.onSclReleased = () => {
          twi.onSclReleased = released;
          twi.busAddress(0x50, false);
          cpu.writeData(TWCR, TWINT | TWSTA | TWEA | TWEN);
        };

        release(TWSTA | TWEA | TWEN);
        cpu.cycles++;
        cpu.tick();

        expect(released).toHaveBeenCalledTimes(2);
        expect(handler.start).not.toHaveBeenCalled();
        expect(twi.busWrite(0x12)).toBe('ack');
        expect(status()).toBe(0x80);
      });
    });

    // 데이터시트 22.4, 22.8 Figure 22-21: 다른 마스터와 함께 보내다 SDA에 1을 낸 마스터는 버스를 잃는다.
    describe('중재 상실', () => {
      /** START를 끝내고 `sla`(기본 SLA+W 0x80)를 보내는 중인 마스터 */
      function connecting(bits = TWEA | TWEN, sla = 0x80) {
        const slave = createSlave(bits);
        slave.release(TWSTA | bits);
        slave.twi.completeStart();
        slave.cpu.writeData(TWDR, sla);
        slave.release(bits);
        expect(slave.handler.connectToSlave).toHaveBeenCalledOnce();
        return slave;
      }

      /** 0x18 또는 0x40에서 `bits`로 지워 다음 동작을 진행 중인 마스터 */
      function transferring(sla: number, bits: number) {
        const slave = connecting(TWEA | TWEN, sla);
        slave.twi.completeConnect(true);
        slave.cpu.writeData(TWDR, 0x55);
        slave.release(bits);
        return slave;
      }

      it.each([
        ['주소 없음', TWEA | TWEN, undefined, false, 0x38, 0x80],
        ['자기 주소 SLA+W', TWEA | TWEN, 0x50, false, 0x68, 0xa0],
        ['일반 호출', TWEA | TWEN, 0, false, 0x78, 0x00],
        ['자기 주소 SLA+R', TWEA | TWEN, 0x50, true, 0xb0, 0xa1],
        ['TWEA=0의 자기 주소', TWEN, 0x50, false, 0x38, 0xa0],
      ])(
        'SLA 중 중재 상실(%s)은 Figure 22-21의 상태가 되고 주소를 넘기면 TWDR이 그 주소 바이트다',
        (_name, bits, address, read, expected, twdr) => {
          const { cpu, twi, status, flag } = connecting(bits);
          cpu.data[TWAR] = 0xa1; // TWGCE

          twi.completeArbitrationLost(address, read);

          expect([status(), flag(), cpu.data[TWDR]]).toEqual([expected, TWINT, twdr]);
        },
      );

      it.each([
        ['데이터 쓰기', 0x80, TWEA | TWEN],
        ['NACK을 보내는 읽기', 0x81, TWEN],
      ])('%s 중에 중재를 잃으면 주소를 넘겨도 0x38이다', (_name, sla, bits) => {
        const { twi, status } = transferring(sla, bits);

        twi.completeArbitrationLost(0x50, false);

        expect(status()).toBe(0x38);
      });

      it.each([
        ['ACK을 보내는 읽기', () => transferring(0x81, TWEA | TWEN)],
        ['STOP', () => transferring(0x80, TWSTO | TWEN)],
        [
          'START',
          () => {
            const slave = createSlave();
            slave.release(TWSTA | TWEA | TWEN);
            return slave;
          },
        ],
      ])('%s 중의 중재 상실은 무시한다', (_name, setup) => {
        const { twi, flag } = setup();

        twi.completeArbitrationLost(0x50, false);

        expect(flag()).toBe(0);
      });

      it('에뮬레이터 정책: 데이터 중 중재를 잃으면 TWDR은 그대로다', () => {
        const { cpu, twi } = transferring(0x80, TWEA | TWEN);

        twi.completeArbitrationLost(0x50, false);

        expect(cpu.data[TWDR]).toBe(0x55);
      });

      it.each([
        ['TWSTA=1이면 새 START를 요청한다', TWSTA | TWEA | TWEN, 1],
        ['TWSTA=0이면 START 없이 미지정이다', TWEA | TWEN, 0],
      ])('0x38을 지울 때 %s', (_name, bits, starts) => {
        const { twi, handler, released, release, status } = connecting();
        twi.completeArbitrationLost();
        handler.start.mockClear();

        release(bits);

        expect(released).toHaveBeenCalledOnce();
        expect(handler.start).toHaveBeenCalledTimes(starts);
        if (starts) {
          expect(handler.start).toHaveBeenCalledWith(false);
          twi.completeStart();
          expect(status()).toBe(0x08);
        }
      });

      it('0x68 뒤에는 슬레이브 수신이 이어져 데이터가 0x80이다', () => {
        const { twi, release, status } = connecting();
        twi.completeArbitrationLost(0x50, false);
        release();

        expect(twi.busWrite(0x12)).toBe('ack');
        expect(status()).toBe(0x80);
      });

      it('connectToSlave 안에서 바로 중재를 잃어도 0x68이 되고 TWI 벡터로 들어간다', () => {
        const { cpu, twi, handler, release } = createSlave(TWEA | TWEN | TWIE);
        handler.connectToSlave.mockImplementation(() => twi.completeArbitrationLost(0x50, false));
        release(TWSTA | TWEA | TWEN | TWIE);
        twi.completeStart();
        cpu.writeData(TWDR, 0x80);
        cpu.data[SREG] = 0x80;
        cpu.pc = 0;

        release(TWEA | TWEN | TWIE);

        expect(cpu.data[TWSR] & 0xf8).toBe(0x68);
        expect(cpu.pc).toBe(0x30);
      });
    });

    describe('중단, 리셋, 호스트 계약', () => {
      it.each([
        ['TWEN 끄기', (cpu: CPU) => cpu.writeData(TWCR, 0)],
        ['cpu.reset()', (cpu: CPU) => cpu.reset()],
      ])('에뮬레이터 정책: 주소 지정 중 %s는 알리지 않고 세션을 끝낸다', (_name, stop) => {
        const { cpu, twi, released } = createSlave();
        twi.busAddress(0x50, false);
        cpu.writeData(TWCR, TWINT | TWEA | TWEN);

        stop(cpu);
        cpu.cycles++;
        cpu.tick();
        cpu.writeData(TWAR, 0xa0);
        cpu.writeData(TWCR, TWEA | TWEN);

        expect(released).not.toHaveBeenCalled();
        expect(twi.busWrite(0x12)).toBe('nack');
      });

      it('에뮬레이터 정책: 방향에 맞지 않는 바이트와 지정 중의 주소에는 응답하지 않고 상태를 바꾸지 않는다', () => {
        const receiver = createSlave();
        receiver.twi.busAddress(0x50, false);
        receiver.release();
        const transmitter = createSlave();
        transmitter.twi.busAddress(0x50, true);
        transmitter.release();

        expect(receiver.twi.busRead(true)).toBe(0xff);
        expect(receiver.twi.busAddress(0x50, false)).toBe('nack');
        expect(transmitter.twi.busWrite(0x12)).toBe('nack');
        for (const { cpu } of [receiver, transmitter]) {
          expect([cpu.data[TWSR] & 0xf8, cpu.data[TWCR] & TWINT]).toEqual([0xf8, 0]);
        }
        expect(receiver.twi.busWrite(0x12)).toBe('ack');
        expect(transmitter.twi.busRead(true)).toBe(0xa1);
      });
    });
  });
});
