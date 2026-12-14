import { expect, test } from 'bun:test';
import { legacyEditNotes, readEditNotes } from '../server/production/editNotes';

test('剪辑说明保留有效决定，越界时间不跳转，坏数据和工具步骤不影响交付', () => {
  expect(readEditNotes('not json', 12)).toBeUndefined();
  expect(readEditNotes('[]', 12)).toBeUndefined();
  const raw = JSON.stringify([null, {}, { text: 123 }, { text: ' ' }, { text: '正在使用工具 · Bash' },
    { text: '开头淡入', at: 0 }, { text: ' 结尾淡出 ', at: 12 }, { text: '保留原声', at: -1 }]);
  expect(readEditNotes(raw, 12)).toEqual([{ at: 0, text: '开头淡入' }, { text: '结尾淡出' }, { text: '保留原声' }]);
});

test('旧版识别成片时间和重复说明，不把文件操作、计划、问答或原片时间当成决定', () => {
  const reply = '1. **[00:12.5]** 剪掉了重复的半句。\n在 0:28 缩短了停顿。';
  const steps = ['先删除临时文件', '我会保留原声', '原片 0:05 的停顿准备剪掉', '保留结尾吗？', '你：删去开头', reply];
  expect(legacyEditNotes([{ message: '剪掉开头', reply, steps, versionN: 1 }], 1, 40)).toEqual([
    { at: 12.5, text: '剪掉了重复的半句' }, { at: 28, text: '缩短了停顿' },
  ]);
});
