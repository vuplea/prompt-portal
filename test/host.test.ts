import { expect, test } from 'bun:test';

import { shiftEnterAsNewline } from '../cli/host';

// win32-input-mode key events: CSI Vk ; Sc ; Uc ; Kd ; Cs ; Rc _
const enter = (uc: number, down: number, state: number) => `\x1b[13;28;${uc};${down};${state};1_`;
const SHIFT = 0x10;
const NUMLOCK = 0x20;
const LEFT_CTRL = 0x08;
const LEFT_ALT = 0x02;

test('Shift+Enter carries LF, key down and key up', () => {
  expect(shiftEnterAsNewline(enter(13, 1, SHIFT) + enter(13, 0, SHIFT)))
    .toBe(enter(10, 1, SHIFT) + enter(10, 0, SHIFT));
});

test('lock keys do not hide the Shift', () => {
  expect(shiftEnterAsNewline(enter(13, 1, SHIFT | NUMLOCK))).toBe(enter(10, 1, SHIFT | NUMLOCK));
});

test('plain Enter and Ctrl/Alt chords pass through', () => {
  for (const state of [0, NUMLOCK, SHIFT | LEFT_CTRL, SHIFT | LEFT_ALT]) {
    expect(shiftEnterAsNewline(enter(13, 1, state))).toBe(enter(13, 1, state));
  }
});

test('other input passes through', () => {
  const input = 'ab\r\x1b[65;30;97;1;16;1_\x1b[A';
  expect(shiftEnterAsNewline(input)).toBe(input);
});
