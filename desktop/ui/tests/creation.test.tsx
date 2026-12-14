import { afterEach, beforeEach, expect, jest, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { api } from '../src/api';
import { Ctx } from '../src/store';
let Onboarding: typeof import('../src/views/Onboarding').Onboarding;
let Splice: typeof import('../src/work/Splice').Splice;
let Chat: typeof import('../src/views/Chat').Chat;
let WorkView: typeof import('../src/views/Work').WorkView;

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

// Radix chooses its layout effects at module load and uses browser globals for portals and focus.
const browserKeys = ['Node', 'NodeFilter', 'HTMLElement', 'HTMLInputElement', 'HTMLFormElement', 'DocumentFragment', 'HTMLSelectElement', 'Element',
  'MutationObserver', 'ResizeObserver', 'CustomEvent', 'Event', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame'] as const;
const original = new Map(browserKeys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));

beforeEach(async () => {
  const window = new Window();
  Object.assign(globalThis, { window, document: window.document, sessionStorage: window.sessionStorage,
    location: window.location, IS_REACT_ACT_ENVIRONMENT: true });
  for (const key of browserKeys) Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
  ({ Onboarding } = await import('../src/views/Onboarding'));
  ({ Splice } = await import('../src/work/Splice'));
  ({ Chat } = await import('../src/views/Chat'));
  ({ WorkView } = await import('../src/views/Work'));
  Object.assign(window, { SHIZHEN_TOKEN: 'test' });
  jest.useFakeTimers();
  sent = undefined;
  spyOn(api, 'get').mockImplementation(async () => ({ status: 'done', turns: [] }));
  spyOn(api, 'post').mockImplementation(async (path, data) => {
    if (path.endsWith('/chat') || path.endsWith('/message')) sent = data;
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
  for (const [key, descriptor] of original) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  for (const key of ['window', 'document', 'sessionStorage', 'location', 'IS_REACT_ACT_ENVIRONMENT']) Reflect.deleteProperty(globalThis, key);
});

test('no countdown; retry submits the brief and only newly selected materials in order', async () => {
  await act(async () => { jest.advanceTimersByTime(6000); });
  expect(sent).toBeUndefined();
  await click('＋ 添加素材');
  const choices = [...document.querySelectorAll<HTMLButtonElement>('.mp-card [data-mp-cell]')];
  expect(choices).toHaveLength(2);
  await act(async () => choices[1].click());
  await act(async () => choices[0].click());
  await click('添加');
  await click('发送');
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
  expect(document.querySelectorAll('.sources [role=switch][aria-checked=true]')).toHaveLength(0);
  expect(document.querySelector<HTMLInputElement>('input[type=file]')?.accept).toBe('image/*,video/*,audio/*,.pdf,.doc,.docx,.txt,.md,.rtf,.ppt,.pptx,.xls,.xlsx,.csv');
});

test('first use selects the logged in assistant, keeps models in advanced settings and explains setup', async () => {
  spyOn(api, 'get').mockImplementation(async () => [
    { id: 'claude', available: false, loggedIn: false, models: [] },
    { id: 'bp', available: true, loggedIn: true, models: ['test/model'] },
  ]);
  const render = (key: number) => act(async () => root.render(<Ctx.Provider value={studio as never}>
    <Onboarding key={key} onCreate={() => {}} /></Ctx.Provider>));
  await render(1);
  await click('一句话开始');
  expect(document.querySelector('.agent-picker [aria-expanded]')?.getAttribute('aria-expanded')).toBe('false');
  await click('制作选项');
  expect(document.querySelector('[aria-label=助手]')?.textContent).toBe('bp');
  expect(document.querySelector('[aria-label=模型]')?.textContent).toBe('跟随助手设置');
  spyOn(api, 'get').mockImplementation(async () => []);
  await render(2);
  await click('一句话开始');
  await click('查看设置方法');
  expect(document.body.textContent).toContain('codex login');
  expect(document.body.textContent).toContain('install');
});

test('live conversation keeps the question and timer without previews or tool logs', async () => {
  const data = { ...studio, jobs: { job: { id: 'job', kind: 'produce', videoAction: 'film', canInterject: true, workId: 'w',
    status: 'running', createdAt: new Date().toISOString(), log: ['整理素材', '制作', '测试构图', '处理音画', '正在操作作品文件', 'preview:test.png', '等你回复：横屏吗？'] } } };
  await act(async () => root.render(<Ctx.Provider value={data as never}><WorkView id="w" /></Ctx.Provider>));
  expect(document.querySelector('.live-chat img')).toBeNull();
  expect(document.body.textContent).not.toMatch(/测试构图|处理音画|正在操作作品文件|preview:/);
  expect(document.body.textContent).toContain('横屏吗？');
  expect(document.querySelector('.video-status time')?.textContent).toContain('已用');
  expect(document.querySelector('.video-steps')).not.toBeNull();
  expect(document.querySelector('.live-chat button')?.textContent).toBe('回复');
});

test('edit notes seek only timed decisions, including zero, and hide when absent', async () => {
  const { EditNotes } = await import('../src/work/EditNotes');
  const version = { n: 2, editNotes: [{ at: 0, text: '开场切入' }, { at: 12.5, text: '删掉停顿' }, { text: '保留原声' }] };
  const times: number[] = [];
  await act(async () => root.render(<EditNotes version={version as never} seek={at => times.push(at)} />));
  expect(document.body.textContent).toContain('剪辑说明 v2');
  expect(document.body.textContent).toContain('全片保留原声');
  for (const button of document.querySelectorAll<HTMLButtonElement>('.edit-notes button')) button.click();
  expect(times).toEqual([0, 12.5]);
  await act(async () => root.render(<EditNotes version={{ n: 1 } as never} seek={() => {}} />));
  expect(document.querySelector('.edit-notes')).toBeNull();
});

test('voice material plays directly in the drawer', async () => {
  const { MaterialPreview } = await import('../src/views/Materials');
  await act(async () => root.render(<MaterialPreview big m={{ kind: 'voice', file: 'a.m4a', id: 'voice', projectId: 'p', createdAt: '', capturedAt: '' }} />));
  expect(document.querySelector('audio')?.controls).toBe(true);
  expect(document.querySelector('audio')?.getAttribute('src')).toContain('/voice/file');
});

test('review marks all three changed shots and calls out the two outside the selection', async () => {
  const segments = [1,2,3].map(n => ({ id: String(n), caption: '镜头', overlays: [], by: { agent: 'codex' }, src: { start: n-1, end: n } }));
  const base = { n: 1, createdAt: new Date().toISOString(), by: { agent: 'codex' }, note: '', materialIds: [], edit: { segments }, changedSegmentIds: [] };
  const v = { ...base, n: 2, parent: 1, frameChecked: true, changedSegmentIds: ['1','2','3'], outsideSegmentIds: ['1','2'] };
  const data = { ...studio, works: [{ ...work, title: '三次日落', currentVersion: 2, versions: [base,v], comments: [] }] };
  await act(async () => root.render(<Ctx.Provider value={data as never}><WorkView id="w" /></Ctx.Provider>));
  expect(document.querySelectorAll('.changed-label')).toHaveLength(3);
  expect(document.querySelector('[role=alert]')?.textContent).toContain('第 1、2 段');
});

const openChat = (id: string, replies: object[] = []) => {
  const data = { ...studio, route: { view: 'chat', id }, conversations: { data: [{ id, title: '拍什么？' }] },
    chat: { data: { projectId: 'p', replies }, update: () => {} } };
  return act(async () => root.render(<Ctx.Provider value={data as never}><Chat /></Ctx.Provider>));
};

test('Mac reopens the phone thread with Markdown, material and the work card', async () => {
  const now = new Date().toISOString();
  const film = { ...work, title: '清晨', currentVersion: 1,
    versions: [{ n: 1, parent: null, createdAt: now, by: { agent: 'codex' }, note: '', changedSegmentIds: [],
      edit: { segments: [{ id: 's', src: { start: 0, end: 2 }, caption: '', overlays: [], by: { agent: 'codex' } }] } }] };
  const data = { ...studio, works: [film], route: { view: 'chat', id: 'p' },
    conversations: { data: [{ id: 'p', title: '拍什么？' }] },
    chat: { data: { projectId: 'p', replies: [
      { id: 'r', userText: '拍什么？', text: '**清晨**\n\n- 码头\n- 渡船\n\n<img src="x">',
        materialIds: ['a'], createdAt: now },
      { id: 'start', entry: 'receipt', proposalId: 'p1', workId: 'w', text: '已开始制作', createdAt: now },
    ] }, update: () => {} } };
  await act(async () => root.render(<Ctx.Provider value={data as never}><Chat /></Ctx.Provider>));
  const log = document.querySelector('[role=log]')!;
  expect(log.textContent).toContain('拍什么？');
  expect(log.querySelector('strong')?.textContent).toBe('清晨');
  expect(log.querySelectorAll('li')).toHaveLength(2);
  expect(log.querySelector('.assistant-text img')).toBeNull();
  expect(log.querySelector('.chat-files img')?.getAttribute('src')).toContain('/a/file');
  expect(log.querySelector('[data-work="w"]')?.textContent).toContain('清晨');
  await click('照片');
  expect(document.querySelector('[role=dialog] img')?.getAttribute('src')).toContain('/a/file');
  await click('素材库');
  expect(location.hash).toBe('#/lib?focus=a');
  await click('审片');
  expect(location.hash).toBe('#/works/w');
});

test('silent receipt shows only attachments; drafts and failed batches stay with their chat', async () => {
  await openChat('p', [{ id: 'r', text: '', attachmentIds: ['a'], createdAt: new Date().toISOString() }]);
  expect(document.querySelector('.chat-files img')).not.toBeNull();
  expect(document.body.textContent).not.toContain('已收到');
  expect(document.querySelector('.assistant-text')).toBeNull();
  await openChat('a');
  const prompt = '从最近的素材里挑个选题';
  await click(prompt);
  await click('＋ 添加素材');
  await act(async () => document.querySelector<HTMLButtonElement>('.mp-card [data-mp-cell]')!.click());
  await click('添加');
  await openChat('b');
  expect(document.querySelector('textarea')!.value).toBe('');
  await openChat('a');
  const attempts: unknown[] = [];
  spyOn(api, 'post').mockImplementation(async (_path, data) => {
    attempts.push(data);
    if (attempts.length === 1) throw Error('网络断开');
    return { id: 'ok' };
  });
  await click('发送');
  expect(document.querySelector('[role=alert]')?.textContent).toBe('网络断开');
  expect(document.querySelector('textarea')!.value).toBe(prompt);
  await click('重试');
  expect(attempts[0]).toMatchObject({ conversationId: 'a', materialIds: ['a'], text: prompt });
  expect(attempts[1]).toEqual(attempts[0]);
  expect(document.querySelector('textarea')!.value).toBe('');
});

test('a partial answer is updated in place without duplicating the turn', async () => {
  const { upsertReply } = await import('../src/useConversationData');
  const reply = { id: 'r', projectId: 'p', text: '开场', createdAt: new Date().toISOString() };
  await openChat('p', [reply]);
  const article = document.querySelector('article');
  const data = upsertReply({ projectId: 'p', replies: [reply] }, { ...reply, text: '开场 **保留原声**' });
  await openChat('p', data.replies);
  expect(document.querySelectorAll('article')).toHaveLength(1);
  expect(document.querySelector('article')).toBe(article);
  expect(article?.querySelector('strong')?.textContent).toBe('保留原声');
});

test('uploads start together; retry reuses the failed clientId, queued sends preserve order across chats', async () => {
  const { useChatDraft } = await import('../src/views/chat/useChatDraft');
  let state!: ReturnType<typeof useChatDraft>;
  function Probe({ id }: { id: string }) {
    state = useChatDraft(id);
    return null;
  }
  const mount = (id: string) => act(async () => root.render(<Probe id={id} />));
  const transfers: { id: string; progress(n: number): void; finish(m: { id: string }): void; fail(e: Error): void }[] = [];
  spyOn(api, 'upload').mockImplementation((_path, form, progress) => new Promise((finish, fail) => {
    transfers.push({ id: String(form.get('clientId')), progress: progress!, finish, fail });
  }));
  await mount('a');
  await act(async () => state.add('p', [new File(['a'], '1.png'), new File(['b'], '2.mp4')]));
  expect(transfers).toHaveLength(2);
  await act(async () => {
    transfers[0].progress(42);
    transfers[1].fail(new Error('断开'));
  });
  expect(state.draft.files[0].progress).toBe(42);
  expect(state.draft.files[1].error).toBe('断开');
  await act(async () => state.retry('p', state.draft.files[1]));
  expect(transfers.map(t => t.id)).toEqual([transfers[0].id, transfers[1].id, transfers[1].id]);
  const sentIds: string[][] = [];
  const post = async (_batchId: string, text: string, ids: string[]) => { sentIds.push([...ids, text]); };
  await act(async () => state.send('p', post));
  expect(state.draft.outgoing).toHaveLength(1);
  await act(async () => state.edit({ text: '第二条' }));
  await act(async () => state.send('p', post));
  expect(state.draft.outgoing).toHaveLength(2);
  await act(async () => state.edit({ text: '第三条草稿' }));
  await mount('b');
  await act(async () => transfers[2].finish({ id: 'second' }));
  expect(sentIds).toEqual([]);
  await act(async () => transfers[0].finish({ id: 'first' }));
  expect(sentIds).toEqual([['first', 'second', ''], ['第二条']]);
  expect(state.draft.files).toHaveLength(0);
  await mount('a');
  expect(state.draft.text).toBe('第三条草稿');
  expect(state.draft.outgoing).toHaveLength(0);
});

test('shot picker starts on the current cut and submits just the three source versions', async () => {
  const versions = [1, 2].map(n => ({ n, shotBased: true, edit: {
    segments: [0, 2, 4].map(start => ({ src: { start, end: start + 2 }, caption: '日落' })),
  } }));
  const mount = document.createElement('div');
  mount.id = 's-app';
  document.body.append(mount);
  await act(async () => root.render(<Splice work={{ ...work, versions } as never} base={versions[1] as never}
    close={() => {}} submit={picks => { sent = picks; }} />));
  expect(document.querySelector<HTMLButtonElement>('.splice footer button:last-child')?.disabled).toBe(true);
  await click('第 1 段用 v1');
  await click('第 2 段用 v1');
  await click('拼成新版本');
  expect(sent).toEqual([1, 1, 2]);
});

test('review distinguishes unchecked frames and shows the old and new words for the active shot', async () => {
  const segments = [1,2].map(n => ({id:String(n),caption:'窗户',overlays:[],by:{agent:'codex'},src:{start:n-1,end:n}, sourceId:'src'+n,speech:'十元',narration:'一元',subtitle:'10元'}));
  const base = {n:1,createdAt:new Date().toISOString(),by:{agent:'codex'},note:'',materialIds:[],edit:{segments},changedSegmentIds:[]};
  const v = {...base,n:2,parent:1,frameChecked:false,changedSegmentIds:['1'],uncheckedSegmentIds:['2'],
    edit:{segments:[{...segments[0],speech:'五元',narration:'零元',subtitle:'5元'},segments[1]]}};
  const data = {...studio, works:[{...work,currentVersion:2,versions:[base,v],comments:[]}]};
  await act(async () => root.render(<Ctx.Provider value={data as never}><WorkView id="w" /></Ctx.Provider>));
  expect(document.querySelectorAll('.changed-label')).toHaveLength(1);
  expect(document.body.textContent).toContain('第 2 段无法核实');
  expect(document.querySelector('.spoken-lines mark')?.textContent).toBe('零');
  expect(document.querySelector('.spoken-lines')?.textContent).toContain('成片转写十元 → 五元');
  expect(document.querySelector('.spoken-lines')?.textContent).toContain('助手标注，未核实旁白：零元 · 字幕：5元');
});

test('a running job accepts material-only interjections in selection order', async () => {
  const { LiveChat } = await import('../src/work/LiveChat');
  const job = { id:'j', projectId:'p', status:'running', canInterject:true, videoAction:'film', log:[] };
  const materials = ['photo','video','voice','note'].map((kind,i) => ({
    kind, id:String(i), file:kind, filename:kind, projectId:'p',
  }));
  await act(async () => root.render(<Ctx.Provider value={{...studio,materials} as never}><LiveChat job={job as never} /></Ctx.Provider>));
  expect(document.querySelector<HTMLInputElement>('.live-files input')?.multiple).toBe(true);
  await click('＋ 添加素材');
  for (const label of ['voice','video','photo','note']) await click(label);
  await click('添加');
  await click('发送');
  expect(sent).toEqual({message:'',materialIds:['2','1','0','3']});
  expect(document.body.textContent).toContain('未交付的样片会丢弃');
  await click('＋ 添加素材');
  await click('voice');
  await click('添加');
  await click('打断并发送');
  expect(sent).toEqual({message:'',materialIds:['2'],interrupt:true});
});

test('speech matching uses time and source, never segment position', async () => {
  const { sourceMatch } = await import('../src/work/timeline');
  const a = {id:'1',src:{start:0,end:1},sourceId:'A',speech:'原声',by:{agent:'manual' as const},caption:'',overlays:[]};
  const b = {...a,id:'2',sourceId:'B',src:{start:1,end:2}};
  expect(sourceMatch({...a,id:'3'},[b,a])).toBe(a);
  expect(sourceMatch({...a,sourceId:'B'},[a,b])).toBeUndefined();
  expect(sourceMatch({...a,src:b.src},[a,b])).toBeUndefined();
  expect(sourceMatch(a,[a,a])).toBeUndefined();
});

test('retry after uncertain finalize keeps automatic A, skips successful C and never targets manual B', async () => {
  const { Publish } = await import('../src/work/Publish');
  const calls: [string,unknown][] = [];
  const host = document.createElement('div');
  host.id = 's-app';
  document.body.appendChild(host);
  const data = { auto:['A','C'], snapshot:'original', workId:'w',versionN:1,projectId:'p',destination:'douyin',
    title:'t',body:'b',tags:[],coverUrl:'/cover',videoUrl:'/video' };
  spyOn(api,'get').mockImplementation(async path => path === '/api/accounts' ? {
    accounts:[{id:'A',platform:'xiaohongshu',status:'ok',nickname:'账号A'},{id:'B',platform:'douyin',status:'ok',nickname:'账号B'},{id:'C',platform:'weibo',status:'ok',nickname:'账号C'}],
    bridge:{available:true},
  } : [{accountId:'C',platform:'douyin',versionN:1,status:'success',id:'done'}]);
  spyOn(api,'post').mockImplementation(async (path,body) => { calls.push([path,body]); throw Error('结果不确定'); });
  await act(async()=>root.render(<Ctx.Provider value={studio as never}><Publish data={data} close={()=>{}} /></Ctx.Provider>));
  await act(async()=>{ jest.advanceTimersByTime(10); });
  await click('确认定稿并公开发布');
  await click('已核对，重试公开发布到 账号A');
  expect(calls[1]).toEqual(['/api/works/w/finalize',{versionN:1,confirmed:true,snapshot:'original',retryUncertain:true}]);
  const select = document.querySelector('select')!;
  await act(async()=>{select.value='private'; select.dispatchEvent(new window.Event('change',{bubbles:true}));});
  expect(document.body.textContent).not.toContain('已核对，重试');
});

test('25 fps stepping follows real frame PTS, including irregular gaps, and retains the selected time', async () => {
  const { Player } = await import('../src/work/Player');
  const video = { current: null as HTMLVideoElement | null };
  const times: number[] = [];
  let ref = '';
  spyOn(api,'get').mockImplementation(async () => [0,.04,.08,.12,.20]);
  await act(async () => root.render(<Player video={video} src="/api/works/w/versions/1/video?token=test"
    time={0} start={0} active={0} comments={[]} update={()=>{}} shots={[{id:'one',at:0,until:1}] as never}
    seek={t=>{ video.current!.currentTime=t; times.push(t); }} cite={m=>{ref=m.id;}} />));
  for (let i=0;i<4;i++) await click('下一帧');
  await click('上一帧');
  expect(times).toEqual([.04,.08,.12,.20,.12]);
  await click('＋ 引用当前帧');
  expect(ref).toBe('frame:120');
});

test('closed mailbox hides interrupt and offers unsent attachments as a next-round draft', async () => {
  const data = { ...studio, jobs: { job: { id: 'job', kind:'produce', videoAction:'film', workId:'w', projectId:'p',
    status:'running', canInterject:true, createdAt:'', log:[] } } };
  const render = async () => act(async () => root.render(<Ctx.Provider value={{...data} as never}><WorkView id="w" /></Ctx.Provider>));
  await render();
  await click('＋ 添加素材');
  await act(async () => document.querySelector<HTMLButtonElement>('.mp-card [data-mp-cell]')!.click());
  await click('添加');
  data.jobs.job.canInterject=false;
  await render();
  expect(document.body.textContent).not.toContain('打断并发送');
  data.jobs.job.status='done';
  await render();
  await click('带入下一轮草稿');
  expect(document.body.textContent).toContain('已选 1 份');
  expect(sent).toBeUndefined();
});

test('review shows a pending transcript, not an invented text difference', async () => {
  const { SpokenLines } = await import('../src/work/SpokenLines');
  await act(async () => root.render(<SpokenLines shot={{speechPending:true,narration:'拾帧'} as never} />));
  expect(document.body.textContent).toContain('转写中');
  expect(document.querySelector('mark')).toBeNull();
});

test('stream snapshots resist stale acknowledgements, stop and retry preserve the original attachments', async () => {
  const { upsertReply } = await import('../src/useConversationData');
  const partial = { id: 'r', projectId: 'p', userText: '开场？', attachmentIds: ['a'], materialIds: ['b'],
    createdAt: '', text: '海风\n```', status: 'pending' as const, revision: 2 };
  const thread = { projectId: 'p', replies: [partial] };
  expect(upsertReply(thread, { ...partial, revision: 0, text: '' })).toBe(thread);
  await openChat('a', thread.replies);
  expect(document.querySelector('.chat-partial')?.textContent).toBe(partial.text);
  const stopped = { ...partial, status: 'stopped' as const, revision: 3 };
  const requests: unknown[] = [];
  spyOn(api, 'post').mockImplementation(async (path, data) => { requests.push([path, data]); return stopped; });
  await click('停止');
  expect(requests[0]).toEqual(['/api/replies/r/stop', undefined]);
  await openChat('a', [stopped]);
  await click('重试');
  expect(requests[1]).toMatchObject(['/api/projects/p/chat', { conversationId: 'a', materialIds: ['a'], text: '开场？' }]);
});

test('chat timestamps only show across 5+ min gaps, groups version notes with cards, hides forward ack and shows waiting bar', async () => {
  const t0 = '2026-12-14T10:00:00.000Z';
  const t1 = '2026-12-14T10:01:00.000Z';
  const t2 = '2026-12-14T10:02:00.000Z';
  const tLate = '2026-12-14T10:08:00.000Z';
  const seg = { id: 's', src: { start: 0, end: 6 }, caption: '海面', overlays: [], by: { agent: 'codex' } };
  const film = {
    ...work, id: 'w', conversationId: 'p', title: '海边的午后', currentVersion: 2,
    versions: [
      { n: 1, parent: null, createdAt: t1, by: { agent: 'codex' }, note: '', changedSegmentIds: [], edit: { segments: [seg] } },
      { n: 2, parent: 1, createdAt: tLate, by: { agent: 'codex' }, note: '开头短一点', changedSegmentIds: ['s'], edit: { segments: [seg] } },
    ],
  };
  const waitingJob = {
    id: 'j1', kind: 'produce', videoAction: 'film', workId: 'w', projectId: 'p', status: 'running',
    canInterject: true, createdAt: tLate, stage: { label: '配画面', step: 2, total: 5 },
    log: ['等你回复：开头要保留海浪的声音吗？'],
  };
  const data = {
    ...studio, works: [film], jobs: { j1: waitingJob }, route: { view: 'chat', id: 'p' },
    conversations: { data: [{ id: 'p', title: '海边', workId: 'w' }] },
    chat: {
      data: {
        projectId: 'p',
        replies: [
          { id: 'r1', userText: '做一条短片', text: '我按这个想法做。', createdAt: t0 },
          { id: 'start', entry: 'receipt', proposalId: 'r1', workId: 'w', text: '已开始制作', createdAt: t0 },
          { id: 'ack', userText: '保留海浪声', text: '收到，已转给制作助手。', workId: 'w', jobId: 'j0', createdAt: t1 },
          { id: 'r2', userText: '开头短一点', text: '好，我把开头压短。', workId: 'w', createdAt: t2 },
          { id: 'turn2', entry: 'turn', workId: 'w', versionN: 2, text: '开头压到 3 秒，直接进海面。', createdAt: tLate },
          { id: 'ver2', entry: 'version', workId: 'w', versionN: 2, text: '', createdAt: tLate },
        ],
      },
      update: () => {},
    },
  };
  await act(async () => root.render(<Ctx.Provider value={data as never}><Chat /></Ctx.Provider>));
  // 5 分钟内只出现首条时间，跨 5 分钟的 tLate 才出现第二个时间戳。
  expect(document.querySelectorAll('.chat-stream time')).toHaveLength(2);
  // 隐藏机械转发回执，只保留用户回答气泡。
  expect(document.body.textContent).toContain('保留海浪声');
  expect(document.body.textContent).not.toContain('收到，已转给制作助手');
  // 版本说明与 v2 版本卡同在一个作品归属组内，且说明在版本卡之前。
  const group = document.querySelector('#version-w-2')?.closest('.work-thread-group');
  expect(group).not.toBeNull();
  expect(group?.textContent).toContain('海边的午后 · v2');
  expect(group?.textContent).toContain('开头压到 3 秒，直接进海面。');
  // 正在等回答时输入框上方显示清晰提示条，且改版中只在末尾有一张活跃进度卡。
  expect(document.querySelector('.chat-waiting-bar')?.textContent).toContain('制作助手在等你回答');
  expect(document.querySelector('.chat-waiting-bar')?.textContent).toContain('开头要保留海浪的声音吗？');
  expect(document.querySelectorAll('.work-card.is-live')).toHaveLength(1);
  // 回答后日志切为「你：…」：提示条消失，成片卡具备审片与发布包入口。
  const doneData = { ...data, jobs: { j1: { ...waitingJob, status: 'done', log: ['你：保留'] } } };
  await act(async () => root.render(<Ctx.Provider value={doneData as never}><Chat /></Ctx.Provider>));
  expect(document.querySelector('.chat-waiting-bar')).toBeNull();
  const cardButtons = [...document.querySelectorAll('#work-w .work-card-actions button')].map(b => b.textContent);
  expect(cardButtons).toEqual(['审片', '发布包']);
});

test('sidebar list replaces auto count titles with work titles and keeps human-only action statuses', async () => {
  const { conversationActionStatus, conversationListTitle } = await import('../src/views/chat/timeline');
  const panda = { id: 'w1', projectId: 'p', title: '我们是熊猫血家庭', script: '', currentVersion: 1, versions: [], comments: [], createdAt: '' } as any;
  expect(conversationListTitle('1 段语音', panda)).toBe('我们是熊猫血家庭');
  expect(conversationListTitle('6 张照片', undefined)).toBe('6 张照片');
  expect(conversationListTitle('生辰八字，哪来的八个字？', panda)).toBe('生辰八字，哪来的八个字？');

  const seg = { id: 's', src: { start: 0, end: 3 }, caption: '', overlays: [], by: { agent: 'codex' } };
  const draftWork = {
    ...panda, currentVersion: 3,
    versions: [{ n: 3, parent: 2, createdAt: '', by: { agent: 'codex' }, note: '', changedSegmentIds: [], video: null, edit: { segments: [seg] },
      motion: { draft: true, passed: true, source: '', voice: '', direction: '', images: [], visuals: [], report: [] } }],
  };
  const readyWork = {
    ...panda, currentVersion: 1,
    versions: [{ n: 1, parent: null, createdAt: '', by: { agent: 'codex' }, note: '', changedSegmentIds: [], video: null, edit: { segments: [seg] } }],
  };
  const publishedWork = {
    ...readyWork, publications: [{ id: 'pub1', workId: 'w1', accountId: 'a', platform: 'douyin', status: 'success', title: '', versionN: 1, createdAt: '', updatedAt: '' }],
  };
  expect(conversationActionStatus(draftWork)).toBeUndefined();
  expect(conversationActionStatus(publishedWork)).toBeUndefined();
  expect(conversationActionStatus(readyWork)).toEqual({ text: '待审片', tone: 'normal' });
  expect(conversationActionStatus(readyWork, { id: 'j', kind: 'produce', status: 'running', log: [], createdAt: '' } as any)).toEqual({ text: '制作中', tone: 'active' });
  expect(conversationActionStatus(readyWork, { id: 'j', kind: 'produce', status: 'failed', log: [], createdAt: '' } as any)).toEqual({ text: '制作失败', tone: 'failed' });
});

test('silent receipt shows ask-assistant button and triggers /api/replies/:id/answer', async () => {
  const silent = { id: 'r_silent', projectId: 'p', text: '', attachmentIds: ['a'], materialIds: ['a'], createdAt: new Date().toISOString() };
  let thread = { projectId: 'p', replies: [silent] as any[] };
  const calls: string[] = [];
  spyOn(api, 'post').mockImplementation(async path => {
    calls.push(path);
    return { ...silent, status: 'pending', activity: '正在想…', revision: 1 };
  });
  const render = () => act(async () => root.render(<Ctx.Provider value={{
    ...studio, route: { view: 'chat', id: 'p' }, conversations: { data: [{ id: 'p', title: '照片' }] },
    chat: {
      data: thread,
      update: (fn: (d: typeof thread) => typeof thread) => { thread = fn(thread); },
    },
  } as never}><Chat /></Ctx.Provider>));
  await render();
  expect(document.querySelector('.chat-silent-row')).not.toBeNull();
  expect(document.querySelector('.chat-ask-reply')?.textContent).toBe('让助手回复');
  await click('让助手回复');
  expect(calls).toEqual(['/api/replies/r_silent/answer']);
  await render();
  expect(document.querySelector('.chat-silent-row')).toBeNull();
  expect(document.querySelector('.chat-activity')?.textContent).toContain('正在想');
});
