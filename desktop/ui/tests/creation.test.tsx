import { afterEach, beforeEach, expect, jest, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { api } from '../src/api';
import { Ctx } from '../src/store';
import { CreationHistory, WaitingChat } from '../src/work/CreationChat';
import { WorkView } from '../src/views/Work';

const options = { ratio: '16:9', music: false, voice: 'mac', direction: '左右对比' };
const work = { id: 'w', topicId: 't', projectId: 'p', script: '看这里。', versions: [],
  creation: { brief: '对比截图', options, turns: [] } };
const studio = {
  projects: [{ id: 'p', settings: { production: { agent: 'codex' } } }],
  works: [work], topics: [{ id: 't', materialIds: ['b', 'a'] }], route: {}, jobs: {},
  materials: ['a', 'b', 'c'].map(id => ({ id, projectId: 'p', file: id + '.png', kind: 'photo' })),
  refresh: async () => {},
};
let root: Root;
let sent: unknown;
const click = (label: string) => act(async () => {
  const target = [...document.querySelectorAll('button')].find(b => b.textContent === label || b.getAttribute('aria-label') === label);
  if (!target) throw Error('找不到 ' + label);
  target.click();
});

beforeEach(async () => {
  const window = new Window();
  Object.assign(globalThis, { window, document: window.document, sessionStorage: window.sessionStorage,
    location: window.location, IS_REACT_ACT_ENVIRONMENT: true });
  Object.assign(window, { SHIZHEN_TOKEN: 'test' });
  jest.useFakeTimers();
  sent = undefined;
  spyOn(api, 'get').mockImplementation(async path => path === '/api/motion' ? {
    defaultVoice: 'podcast', voices: [
      { id: 'mac', title: '婷婷', summary: 'Mac 本地配音' },
      { id: 'podcast', title: '真人播客女', summary: 'Fish Audio' },
      { id: 'xiaoxiao', title: '晓晓', summary: 'edge-tts' },
    ],
  } : { status: 'done' });
  spyOn(api, 'post').mockImplementation(async (path, data) => {
    if (path.endsWith('/motion')) sent = data;
    return { id: 'job', matches: [] };
  });
  sessionStorage.setItem('auto-film', work.id);
  root = createRoot(document.body);
  await act(async () => root.render(<Ctx.Provider value={studio as never}><WorkView id="w" /></Ctx.Provider>));
});

afterEach(async () => {
  await act(async () => root.unmount());
  jest.restoreAllMocks();
  jest.useRealTimers();
  window.close();
  for (const key of ['window', 'document', 'sessionStorage', 'location', 'IS_REACT_ACT_ENVIRONMENT']) Reflect.deleteProperty(globalThis, key);
});

test('countdown submits selected images in order, not the entire project', async () => {
  for (let i = 0; i < 5; i++) await act(async () => { jest.advanceTimersByTime(1000); });
  expect(sent).toEqual({ ...options, script: work.script, images: ['b', 'a'], opening: [], inserts: [] });
});

test('collapsing settings keeps reference and opening edits for immediate creation', async () => {
  await click('查看脚本与素材 ↓');
  await click('必出图片 1');
  await click('c.png');
  await click('收起设置 ↑');
  await click('立即制作');
  expect(sent).toEqual({ ...options, script: work.script, images: ['b', 'c'],
    opening: [{ kind: 'image', materialId: 'a', start: 0, end: 2 }], inserts: [] });
});

test('first message shows selected photos in order, opens the original and pauses creation', async () => {
  const photos = () => [...document.querySelectorAll<HTMLImageElement>('.review-mine img')].map(img => img.getAttribute('src')?.split('?')[0]);
  const expected = ['/api/materials/b/file', '/api/materials/a/file'];
  expect(photos()).toEqual(expected);
  expect(document.body.textContent).toContain('参考图 2 张');
  const app = document.createElement('div');
  app.id = 's-app';
  document.body.append(app);
  await click('查看参考图 1');
  expect(app.querySelector('img')?.getAttribute('src')).toStartWith(expected[0]);
  expect(document.body.textContent).not.toContain('秒后自动制作');
  await click('关闭大图');
  for (const chat of [
    <WaitingChat key="waiting" brief={work.creation.brief} images={['b', 'a']} draft="" write={() => {}} />,
    <CreationHistory key="history" work={work as never} complete />,
  ]) {
    await act(async () => root.render(<Ctx.Provider value={studio as never}>{chat}</Ctx.Provider>));
    expect(photos()).toEqual(expected);
  }
});

test('choosing Fish stops the countdown and submits the selected voice', async () => {
  const picker = document.querySelector<HTMLSelectElement>('select[aria-label="配音音色"]')!;
  expect(picker.value).toBe('mac');
  await act(async () => {
    picker.value = 'podcast';
    picker.dispatchEvent(new window.Event('change', { bubbles: true }));
  });
  expect(document.body.textContent).toContain('试听');
  expect(document.body.textContent).not.toContain('秒后自动制作');
  await click('立即制作');
  expect(sent).toMatchObject({ voice: 'podcast' });
});
