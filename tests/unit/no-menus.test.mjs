import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (dir, ext) => fs.readdirSync(path.join(root, dir), { recursive: true }).map(String).filter((f) => f.endsWith(ext) && !f.includes('node_modules'))
  .map((f) => [`${dir}/${f}`, fs.readFileSync(path.join(root, dir, f), 'utf8').split('\n').map((line) => line.replace(/(^|\s)(\/\/|\*|\/\*).*$/, '')).join('\n')]);
const none = (files, banned) => {
  assert.ok(files.length > 10, 'the source files were found');
  for (const [file, text] of files) for (const [pattern, instead] of banned) assert.ok(!pattern.test(text), `${file} has ${pattern}; use ${instead}`);
};

test('the web app has no dropdown menus', () => {
  none(read('web/src', '.tsx'), [
    [/<select\b/, 'Choices'], [/<datalist\b|\slist="/, 'Choices'],
    [/role="(menu|menuitem|listbox|combobox)"/, 'Choices or ActionPanel'], [/aria-haspopup="(menu|listbox|true)"/, 'ActionPanel'],
  ]);
});

test('the Mac app has no dropdown menus', () => {
  none(read('desktop/macos', '.swift'), [
    [/(?<![A-Za-z])Picker\s*\(/, 'SquareChoices or SquareSegments'], [/(?<![A-Za-z])Menu\s*[({]/, 'actionPanel'],
    [/\.contextMenu\b/, 'secondaryActions'], [/\.popover\s*\(/, 'actionPanel'], [/NSPopUpButton|NSComboBox/, 'SquareChoices'],
  ]);
});

test('the Mac app has nothing rounded, including system styles that always are', () => {
  none(read('desktop/macos', '.swift'), [
    [/cornerRadius:\s*[1-9]/, 'a square corner'], [/(?<![A-Za-z])(Capsule|Circle)\s*\(/, 'Rectangle'], [/\.formStyle\(\.grouped\)|GroupBox/, 'SquareForm'],
    [/\.segmented\b/, 'SquareSegments'], [/\.(roundedBorder|bordered|borderedProminent)\b/, 'RoomControlStyle or DetailField'], [/toggleStyle\(\.(switch|button)\)/, 'TerminalToggle'],
  ]);
});

test('the web app has nothing rounded', () => {
  none([...read('web/src', '.css'), ...read('web/src', '.tsx').filter(([f]) => !f.endsWith('Preview.tsx'))], [
    [/border(-[a-z]+)*-radius:(?!\s*(0(px)?(\s+0(px)?)*|var\([^)]*\)(\s+(0|var\([^)]*\)))*|0(\s+(0|var\([^)]*\)))*)\s*[;}])/, 'a square corner'], [/--(radius-[a-z]+|room-radius):(?!\s*0(px)?;)/, 'a square corner'], [/borderRadius/, 'a square corner'],
  ]);
});
