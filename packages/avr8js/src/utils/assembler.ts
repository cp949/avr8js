/**
 * Assemble AVR programs into a list of bytes.
 * Based on code from https://github.com/tadpol/Avrian-Jump,
 * refactored to TypeScript by Uri Shaked.
 *
 * This was written with http://www.atmel.com/atmel/acrobat/doc0856.pdf
 * It is a bit short of features often found in an assembler, but there is enough here to build
 * simple programs and run them.
 *
 * It would be nice someday to add device support, just to give errors on unsupported
 * instructions.  Macros would be nice too.
 *
 * Copyright (C) 2020, Uri Shaked
 * Copyright (c) 2012 Michael Conrad Tadpol Tilstra
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software
 * and associated documentation files (the "Software"), to deal in the Software without
 * restriction, including without limitation the rights to use, copy, modify, merge, publish,
 * distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
 * Software is furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all copies or
 * substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING
 * BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
 * NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
 * DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */

import { OPTABLE, zeroPad, type LabelTable, type Pass1Bytes } from './assembler-opcodes';

export type { LabelTable } from './assembler-opcodes';

interface LineTablePass1 {
  line: number;
  bytes: Pass1Bytes;
  text: string;
  byteOffset: number;
}

export interface LineTable extends LineTablePass1 {
  bytes: string;
}

function passOne(inputdata: string) {
  const lines = inputdata.split('\n');
  const commentReg = /[#;].*$/;
  const labelReg = /^(\w+):/;
  const codeReg = /^\s*(\w+)(?:\s+([^,]+)(?:,\s*(\S+))?)?\s*$/;
  let lt: LineTablePass1;
  let res: string;
  let rets: RegExpMatchArray | null;
  let instruction: string;

  let byteOffset = 0;
  const lableTable: LabelTable = {};
  const replacements: { [key: string]: string } = {};
  const errorTable = [];
  const lineTable = [];

  for (let idx = 0; idx < lines.length; idx++) {
    res = lines[idx].trim();
    if (res.length === 0) {
      continue;
    }
    lt = { line: idx + 1, text: res, bytes: [], byteOffset: 0 };
    res = res.replace(commentReg, '').trim(); /* strip off comments. */
    if (res.length === 0) {
      continue;
    }
    /* check for a label */
    rets = res.match(labelReg);
    if (rets) {
      lableTable[rets[1]] = byteOffset;
      res = res.replace(labelReg, '').trim(); /* strip out label. */
    }
    if (res.length === 0) {
      continue;
    }
    /* Check for a mnemonic line */
    const resMatch = res.match(codeReg);
    try {
      if (resMatch === null) {
        throw "doesn't match as code!";
      }

      if (!resMatch[1]) {
        throw 'Empty mnemonic field!';
      }

      /* do opcode */
      instruction = resMatch[1].toUpperCase().trim();
      /* This switch is ok for just these three.
       * If ever to add more, then need to figure out how to merge all of the
       * mnemonics into the OPTABLE. (or build a seperate internal op table)
       */
      switch (instruction) {
        case '_REPLACE':
          replacements[resMatch[2]] = resMatch[3];
          continue;
        case '_LOC': {
          const num = parseInt(resMatch[2]);
          if (isNaN(num)) {
            throw 'Location is not a number.';
          }
          if (num & 0x1) {
            throw 'Location is odd';
          }
          byteOffset = num;
          continue;
        }
        case '_IW': {
          const num = parseInt(resMatch[2]);
          if (isNaN(num)) {
            throw 'Immeadiate Word is not a number.';
          }
          lt.bytes = zeroPad(num);
          lt.byteOffset = byteOffset;
          byteOffset += 2;
          continue;
        }
      }

      if (!(instruction in OPTABLE)) {
        throw 'No such instruction: ' + instruction;
      }

      /* do replacements on parameters. */
      if (resMatch[2] in replacements) {
        resMatch[2] = replacements[resMatch[2]];
      }
      if (resMatch[3] in replacements) {
        resMatch[3] = replacements[resMatch[3]];
      }

      const bytes = OPTABLE[instruction](resMatch[2], resMatch[3], byteOffset, lableTable);
      lt.byteOffset = byteOffset;
      switch (typeof bytes) {
        case 'function':
        case 'string':
          byteOffset += 2;
          break;
        case 'object' /* assumed as an array. */:
          byteOffset += bytes.length * 2;
          break;
        default:
          throw 'unknown return type from optable.';
      }
      lt.bytes = bytes;
      lineTable.push(lt);
    } catch (err) {
      errorTable.push('Line ' + idx + ': ' + err);
    }
  }

  return {
    labels: lableTable,
    errors: errorTable,
    lines: lineTable,
  };
}

function elementSize(lt: LineTablePass1) {
  return typeof lt.bytes === 'string' ? lt.bytes.length / 2 : lt.bytes.length * 2;
}

/**
 * Handle any forward referenced labels that were deferred in passone.
 */
function passTwo(lineTable: LineTablePass1[], labels: LabelTable) {
  const errorTable = [];
  const lastElement = lineTable[lineTable.length - 1];
  const byteSize = lastElement ? lastElement.byteOffset + elementSize(lastElement) : 0;
  const resultTable = new Uint8Array(byteSize);
  for (const ltEntry of lineTable) {
    try {
      /* Look for functions left over from passone. */
      if (typeof ltEntry.bytes === 'function') {
        ltEntry.bytes = ltEntry.bytes(labels);
      }
      if (
        ltEntry.bytes instanceof Array &&
        ltEntry.bytes.length >= 1 &&
        typeof ltEntry.bytes[0] === 'function'
      ) {
        /* a bit gross. FIXME */
        ltEntry.bytes = ltEntry.bytes[0](labels);
      }

      /* copy bytes out of linetable into the results. */
      switch (typeof ltEntry.bytes) {
        case 'string':
          resultTable[ltEntry.byteOffset + 1] = parseInt(ltEntry.bytes.substr(0, 2), 16);
          resultTable[ltEntry.byteOffset] = parseInt(ltEntry.bytes.substr(2, 4), 16);
          break;
        case 'object' /* also array. */:
          if (ltEntry.bytes.length < 1) {
            throw 'Empty array in lineTable.';
          }
          for (let j = 0, bi = ltEntry.byteOffset; j < ltEntry.bytes.length; j++, bi += 2) {
            const value = ltEntry.bytes[j];
            if (typeof value !== 'string') {
              throw 'Not an array of strings.';
            }
            resultTable[bi + 1] = parseInt(value.substr(0, 2), 16);
            resultTable[bi] = parseInt(value.substr(2, 4), 16);
          }
          break;
        default:
          throw 'unknown return type from optable.';
      }
    } catch (err) {
      errorTable.push('Line: ' + ltEntry.line + ': ' + err);
    }
  }

  return { errors: errorTable, bytes: resultTable, lines: lineTable as LineTable[], labels };
}

/**
 * The assembler.
 */
export function assemble(input: string) {
  const mid = passOne(input);
  if (mid.errors.length > 0) {
    return {
      bytes: new Uint8Array(0),
      errors: mid.errors,
      lines: [],
      labels: {},
    };
  }
  return passTwo(mid.lines, mid.labels);
}
