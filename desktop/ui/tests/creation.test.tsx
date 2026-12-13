import { afterEach, beforeEach, expect, jest, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { api } from '../src/api';
import { Ctx } from '../src/store';
import { Onboarding } from '../src/views/Onboarding';
import { WorkView } from '../src/views/Work';

const work = { id: 'w', projectId: 'p', script: '看这里。', versions: [], materialIds: ['b'] };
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
  spyOn(api, 'get').mockImplementation(async () => ({ status: 'done' }));
  spyOn(api, 'post').mockImplementation(async (path, data) => {
    if (path.endsWith('/chat')) sent = data;
    return { id: 'job' };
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

test('no countdown; retry submits the brief and only newly selected materials in order', async () => {
  await act(async () => { jest.advanceTimersByTime(6000); });
  expect(sent).toBeUndefined();
  const choices = [...document.querySelectorAll<HTMLButtonElement>('.film-picker button')];
  expect(choices).toHaveLength(2);
  await act(async () => choices[1].click());
  await act(async () => choices[0].click());
  await click('继续制作');
  expect(sent).toEqual({ message: '看这里。', materialIds: ['c', 'a'] });
});

test('an onboarding example supplies text, not an identity or a set of compulsory sources', async () => {
  spyOn(api, 'get').mockImplementation(async () => []);
  spyOn(api, 'post').mockImplementation(async (_path, data) => {
    sent = data;
    return { name: '我的项目', type: 'general', settings: { sources: [] } };
  });
  await act(async () => root.render(<Ctx.Provider value={studio as never}><Onboarding onCreate={() => {}} /></Ctx.Provider>));
  await click('一句话开始');
  await act(async () => document.querySelector<HTMLButtonElement>('.obex button')!.click());
  await click('自己设置');
  expect(sent).toMatchObject({ type: 'general' });
  expect(document.querySelector<HTMLSelectElement>('.recog select')?.value).toBe('general');
  await click('下一步');
  await click('下一步');
  expect(document.querySelectorAll('.sources .src.on')).toHaveLength(0);
  expect(document.querySelector<HTMLInputElement>('input[type=file]')?.accept).toBe('image/*,video/*,audio/*');
});
