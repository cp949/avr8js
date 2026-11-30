# AVR8js

JavaScript와 TypeScript에서 AVR 8비트 명령을 실행하고 주변장치를 에뮬레이션한다. AVR 기계어는 호출자가 공급한다.

```sh
npm install @cp949/avr8js
```

```js
import { CPU, avrInstruction } from '@cp949/avr8js';

const cpu = new CPU(new Uint16Array([0x0000]));
avrInstruction(cpu);
cpu.tick();
```

CommonJS의 `require('@cp949/avr8js')`와 번들러의 ESM import를 지원한다. 공개 타입 선언은 패키지에 포함된다.

CPU, 명령어 실행, 타이머, 인터럽트, GPIO·USART 등 공개 진입점은 `src/index.ts`에서 확인할 수 있다. [저장소 README](https://github.com/cp949/avr8js#readme)에 데모와 외부 소비 예제가 있다.
