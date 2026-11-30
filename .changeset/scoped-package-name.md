---
'@cp949/avr8js': minor
---

패키지를 `@cp949/avr8js` 이름으로 게시한다. `avr8js` `0.21.1`에서 갈라진 포크다. 공개 API와 진입점은 같다.

`avr8js`에서 옮겨 오는 코드는 설치 이름과 import 경로를 바꾼다.

```sh
npm uninstall avr8js
npm install @cp949/avr8js
```

```js
import { CPU, avrInstruction } from '@cp949/avr8js';
```
