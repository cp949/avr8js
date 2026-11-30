// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import '@wokwi/elements';
import { LEDElement } from '@wokwi/elements';
import { PinState } from 'avr8js';
import { buildHex } from './compile';
import { CPUPerformance } from './cpu-performance';
import { AVRRunner } from './execute';
import { ExecutionSession } from './execution-session';
import { formatTime } from './format-time';
import './index.css';
import { EditorHistoryUtil } from './utils/editor-history.util';

let editor: any; // eslint-disable-line @typescript-eslint/no-explicit-any
const BLINK_CODE = `
// Green LED connected to LED_BUILTIN,
// Red LED connected to pin 12. Enjoy!

void setup() {
  Serial.begin(115200);
  pinMode(LED_BUILTIN, OUTPUT);
}

void loop() {
  Serial.println("Blink");
  digitalWrite(LED_BUILTIN, HIGH);
  delay(500);
  digitalWrite(LED_BUILTIN, LOW);
  delay(500);
}`.trim();

// Load Editor
declare const window: any; // eslint-disable-line @typescript-eslint/no-explicit-any
declare const monaco: any; // eslint-disable-line @typescript-eslint/no-explicit-any
window.require.config({
  paths: { vs: 'https://cdnjs.cloudflare.com/ajax/libs/monaco-editor/0.33.0/min/vs' },
});
window.require(['vs/editor/editor.main'], () => {
  editor = monaco.editor.create(document.querySelector('.code-editor'), {
    value: EditorHistoryUtil.getValue() || BLINK_CODE,
    language: 'cpp',
    minimap: { enabled: false },
  });
});

// Set up LEDs
const led13 = document.querySelector<LEDElement>('wokwi-led[color=green]');
const led12 = document.querySelector<LEDElement>('wokwi-led[color=red]');

// Set up toolbar
const runButton = document.querySelector<HTMLButtonElement>('#run-button');
const stopButton = document.querySelector<HTMLButtonElement>('#stop-button');
const revertButton = document.querySelector<HTMLButtonElement>('#revert-button');
const statusLabel = document.querySelector('#status-label');
const compilerOutputText = document.querySelector('#compiler-output-text');
const serialOutputText = document.querySelector('#serial-output-text');

const execution = new ExecutionSession({
  compile: buildHex,
  createRunner: (hex) => {
    const runner = new AVRRunner(hex);
    return {
      start: () => executeProgram(runner),
      stop: () => runner.stop(),
    };
  },
  onStateChange: (state) => {
    const idle = state === 'idle';
    runButton.disabled = !idle;
    revertButton.disabled = !idle;
    stopButton.disabled = state !== 'running';
    if (state === 'compiling') {
      statusLabel.textContent = 'Compiling...';
    }
  },
  showCompilerOutput: (output) => {
    compilerOutputText.textContent = output;
  },
});

runButton.addEventListener('click', compileAndRun);
stopButton.addEventListener('click', () => execution.stop());
revertButton.addEventListener('click', setBlinkSnippet);

function executeProgram(runner: AVRRunner) {
  const MHZ = 16000000;

  // Hook to PORTB register
  runner.portB.addListener(() => {
    led12.value = runner.portB.pinState(4) === PinState.High;
    led13.value = runner.portB.pinState(5) === PinState.High;
  });
  runner.usart.onByteTransmit = (value) => {
    serialOutputText.textContent += String.fromCharCode(value);
  };
  const cpuPerf = new CPUPerformance(runner.cpu, MHZ);
  runner.execute((cpu) => {
    const time = formatTime(cpu.cycles / MHZ);
    const speed = (cpuPerf.update() * 100).toFixed(0);
    statusLabel.textContent = `Simulation time: ${time} (${speed}%)`;
  });
}

async function compileAndRun() {
  led12.value = false;
  led13.value = false;

  storeUserSnippet();

  serialOutputText.textContent = '';
  try {
    await execution.run(editor.getModel().getValue());
  } catch (err) {
    alert('Failed: ' + err);
  } finally {
    statusLabel.textContent = '';
  }
}

function storeUserSnippet() {
  EditorHistoryUtil.clearSnippet();
  EditorHistoryUtil.storeSnippet(editor.getValue());
}

function setBlinkSnippet() {
  editor.setValue(BLINK_CODE);
  EditorHistoryUtil.storeSnippet(editor.getValue());
}
