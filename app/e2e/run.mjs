// 실제 저장소(dev_server)를 연결한 화면을 브라우저로 시험한다.
// 준비: cargo build --example dev_server, playwright가 설치된 환경
// 사용: npm run e2e [-- 이름 일부] [--shots 폴더]
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const { chromium } = createRequire(import.meta.url)('playwright');
const args = process.argv.slice(2);
const at = args.indexOf('--shots');
const shots = at >= 0 ? args.splice(at, 2)[1] : null;
const only = args; // 여러 이름을 줄 수 있다

const server = spawn('npx', ['vite'], { stdio: 'ignore', detached: true });
const dir = mkdtempSync(join(tmpdir(), 'team-calendar-e2e-'));
const browser = await chromium.launch();
// 준비하다 멈춰도 개발 서버를 남기지 않는다
const apis = [];
process.on('exit', () => { apis.forEach((a) => a.kill()); try { process.kill(-server.pid); } catch { /* 이미 끝남 */ } });
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit(1));
const wait = async (url) => {
  for (let i = 0; i < 100; i++) {
    try { await fetch(url); return; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error(`${url} 응답 없음`);
};
await wait('http://localhost:1420');
// 처음 한 번은 Vite가 라이브러리를 묶느라 화면을 다시 읽으므로 미리 열어 둔다
{
  const page = await browser.newPage();
  await page.goto('http://localhost:1420');
  await page.waitForSelector('.app,.broken', { timeout: 15000 });
  await page.waitForLoadState('networkidle');
  await page.close();
}

let failed = 0, port = 1500;
const tests = [];
/** `expected`: 시험하려고 일부러 낸 오류라서 콘솔에 나와도 되는 것 */
const test = (name, run, view = { width: 1360, height: 860 }, expected) => tests.push({ name, run, view, expected });

async function one({ name, run, view, expected }) {
  const p = ++port;
  const api = spawn('src-tauri/target/debug/examples/dev_server', [join(dir, String(p)), String(p)], { stdio: 'ignore' });
  apis.push(api);
  const url = `http://127.0.0.1:${p}`;
  const errors = [], peers = [];
  let page;
  const caller = (base) => async (body, path = '') => {
    const r = await fetch(base + path, { method: 'POST', body: JSON.stringify(body) });
    const out = await r.json();
    if (!r.ok) throw new Error(out);
    return out;
  };
  /** 공유를 시험할 친구의 앱. 공유 포트는 서버 포트보다 1000 큰 번호를 쓴다 */
  const peer = async (name) => {
    const q = ++port, base = `http://127.0.0.1:${q}`;
    peers.push(spawn('src-tauri/target/debug/examples/dev_server', [join(dir, String(q)), String(q)], { stdio: 'ignore' }));
    apis.push(peers.at(-1));
    await wait(base);
    const send = caller(base);
    await send({ cmd: 'setup', on: true, port: q + 1000, name }, '/share');
    return { call: send, share: (c) => send(c, '/share'), addr: `127.0.0.1:${q + 1000}`, stop: () => peers.at(-1).kill() };
  };
  try {
    await wait(url);
    const call = caller(url);
    const { zoom = 1, ...size } = view;
    const context = await browser.newContext({ viewport: size, deviceScaleFactor: zoom, timezoneId: 'Asia/Seoul', locale: 'ko-KR' });
    page = await context.newPage();
    page.setDefaultTimeout(4000);
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && !expected?.test(m.text()) && errors.push(m.text()));
    // 2027-01-06 수요일 10시로 고정하고 시간은 흐르게 둔다
    await page.clock.install({ time: new Date('2027-01-06T10:00:00+09:00') });
    await page.route('http://127.0.0.1:1421/**', async (r) => {
      const q = r.request(), res = await fetch(url + new URL(q.url()).pathname, { method: q.method(), body: q.postDataBuffer() ?? undefined });
      await r.fulfill({ status: res.status, body: Buffer.from(await res.arrayBuffer()), contentType: res.headers.get('content-type') ?? undefined, headers: { 'access-control-allow-origin': '*' } });
    });
    const add = (title, start, end, more = {}) =>
      call({ cmd: 'create_event', event: { category_id: 'meet', title, start: `2027-01-${start}`, end: `2027-01-${end}`, ...more } });
    const events = async (from = '2027-01-01', to = '2027-02-01') =>
      (await call({ cmd: 'load', from, to })).events.map((e) => `${e.start.slice(5)}~${e.end.slice(5)} ${e.title}`);
    const until = async (check) => {
      let last;
      for (let i = 0; i < 40; i++) {
        try { return await check(); } catch (e) { last = e; await new Promise((r) => setTimeout(r, 50)); }
      }
      throw last;
    };
    const same = (want, ...range) => until(async () => assert.deepEqual(await events(...range), want));
    const open = async () => { await page.goto('http://localhost:1420'); await page.waitForSelector('#cal'); await page.waitForTimeout(500); };
    /** 시간표에서 날짜와 시각의 화면 좌표 */
    const spot = (day, hour) => page.evaluate(([day, hour]) => {
      const r = document.querySelector(`[data-col="${day}"]`).getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + (r.height / 24) * hour };
    }, [day, hour]);
    const drag = async (a, b, hold) => {
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
      await page.mouse.move(b.x, b.y, { steps: 4 });
      if (hold) await hold();
      await page.mouse.up();
    };
    const center = async (sel) => { const r = await page.locator(sel).first().boundingBox(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, bottom: r.y + r.height, top: r.y }; };
    const shot = async (n) => { if (shots) { await page.waitForTimeout(450); await page.screenshot({ path: join(shots, `${n}.png`) }); } };
    await run({ page, call, add, events, same, open, spot, drag, center, shot, until, peer, port: p, share: (c) => call(c, '/share') });
    assert.deepEqual(errors, []);
    console.log(`통과  ${name}`);
  } catch (e) {
    failed++;
    console.log(`실패  ${name}\n      ${String(e.message).split('\n').slice(0, 12).join('\n      ')}${errors.length ? `\n      화면 오류: ${errors[0].slice(0, 300)}` : ''}`);
    if (shots) await page?.screenshot({ path: join(shots, `실패-${name}.png`) }).catch(() => {});
  } finally {
    await page?.context().close();
    for (const c of [api, ...peers]) c.kill();
  }
}

/** 직접 만든 고르기 칸에서 이름으로 고른다 */
const choose = async (page, box, name) => {
  await page.click(box);
  await page.click(`.pk [role=option]:text-is("${name}")`);
};

test('빈 시간을 끌어 만들고 되돌린다', async ({ page, open, spot, drag, same, shot }) => {
  await open();
  await drag(await spot('2027-01-07', 13), await spot('2027-01-07', 14.5));
  await page.waitForSelector('.ghost.hold');
  await page.keyboard.type('설계 검토');
  await page.click('.chips >> text=마감');
  await shot('new');
  await page.click('.pop >> text=저장');
  await same(['01-07T13:00~01-07T14:30 설계 검토']);
  await page.waitForSelector('[data-d="2027-01-07"][data-k]');
  assert.equal(await page.locator('.ghost').count(), 0);
  await page.keyboard.press('Control+z');
  await same([]);
});

test('옮기고 길이를 바꾼다', async ({ page, open, add, spot, drag, center, same, shot }) => {
  await add('옮길 일정', '05T10:00', '05T11:00');
  await open();
  const a = await center('.ev[data-k]'), b = await spot('2027-01-08', 14);
  await drag(a, { x: b.x, y: b.y + (a.y - (await spot('2027-01-05', 10)).y) }, () => shot('drag'));
  await same(['01-08T14:00~01-08T15:00 옮길 일정']);
  await page.waitForTimeout(500);
  const r = await center('.ev[data-k]');
  await drag({ x: r.x, y: r.bottom - 4 }, await spot('2027-01-08', 16));
  await same(['01-08T14:00~01-08T16:00 옮길 일정']);
  // 끄는 도중 Esc를 누르면 그대로 둔다
  const m = await center('.ev[data-k]'), t = await spot('2027-01-05', 12);
  await page.mouse.move(m.x, m.y); await page.mouse.down(); await page.mouse.move(t.x, t.y, { steps: 5 });
  await page.keyboard.press('Escape'); await page.mouse.up(); await page.waitForTimeout(200);
  await same(['01-08T14:00~01-08T16:00 옮길 일정']);
  assert.equal(await page.locator('.pop:not([hidden])').count(), 0);
});

test('자정을 넘는 일정을 옮긴다', async ({ page, open, add, drag, same, spot }) => {
  await add('야간 작업', '05T22:00', '06T02:00');
  await open();
  assert.equal(await page.locator('.ev[data-k]').count(), 2);
  await page.evaluate(() => (document.querySelector('#cal').scrollTop = 0));
  const a = await spot('2027-01-06', 1.1), b = await spot('2027-01-07', 2.1);
  await drag(a, b);
  await same(['01-06T23:00~01-07T03:00 야간 작업']);
});

test('반복 일정: 하루만, 이후 모두, 전체', async ({ page, open, add, same, shot, until }) => {
  await add('주간 회의', '04T10:00', '04T11:00', { rrule: 'FREQ=WEEKLY', location: '3층 회의실' });
  await open();
  await page.click('.ev[data-k]');
  await shot('show');
  await page.click('.pop >> text=편집');
  await page.fill('.sheet [aria-label="일정 제목"]', '바뀐 회의');
  await shot('editor');
  await page.click('.sheet .btn.k');
  await page.waitForTimeout(300);
  await shot('scope');
  await page.click('text=이 일정만');
  await same(['01-04T10:00~01-04T11:00 바뀐 회의', '01-11T10:00~01-11T11:00 주간 회의', '01-18T10:00~01-18T11:00 주간 회의', '01-25T10:00~01-25T11:00 주간 회의']);
  await page.waitForTimeout(400);
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(600);
  await page.click('.ev[data-k]');
  await page.click('.pop >> text=삭제');
  await page.waitForTimeout(400);
  await page.click('text=이 일정과 이후 모두');
  await same(['01-04T10:00~01-04T11:00 바뀐 회의']);
  await page.click('#snack >> text=되돌리기');
  await until(async () => assert.equal(await page.locator('.ev[data-k]').count(), 1));
});

test('편집 화면: 검사, 종일, 반복 종료일, 저장 전 확인', async ({ page, open, same }) => {
  await open();
  await page.keyboard.press('n');
  await page.click('.pop >> text=자세히');
  await page.waitForTimeout(450);
  await page.fill('.sheet [aria-label="일정 제목"]', '교육');
  await page.fill('.sheet [aria-label="종료 시각"]', '01:00');
  await page.click('.sheet .btn.k');
  assert.match(await page.innerText('.err'), /늦어야/);
  await page.check('.sheet .chk:has-text("종일") .ck');
  await page.check('.sheet .chk:has-text("여러 날") .ck');
  await page.fill('#ed-end', '2027-01-07');
  await choose(page, '#ed-rule', '매주');
  await page.fill('[aria-label^="반복 종료일"]', '2027-01-13');
  await page.fill('.sheet .ed', '첫 줄');
  await page.keyboard.press('Escape');
  await page.click('text=계속 편집');
  await page.click('.sheet .btn.k');
  await same(['01-06T00:00~01-08T00:00 교육', '01-13T00:00~01-15T00:00 교육']);
});

test('빠른 만들기에서 날짜, 시간, 장소를 고친다', async ({ page, open, spot, same, call, until, shot }) => {
  await open();
  const a = await spot('2027-01-06', 13.2);
  await page.mouse.click(a.x, a.y);
  await page.keyboard.type('외부 미팅');
  await page.fill('.pop [aria-label="시작 시각"]', '14:15');
  assert.equal(await page.inputValue('.pop [aria-label="종료 시각"]'), '15:15');
  await page.fill('.pop [aria-label="종료 시각"]', '14:00');
  await page.click('.pop >> text=저장');
  assert.match(await page.innerText('.pop .err'), /늦어야/);
  await page.fill('.pop [aria-label="종료 시각"]', '16:00');
  await page.fill('.pop [aria-label="날짜"]', '2027-01-08');
  await page.fill('.pop [aria-label="장소"]', '3층 회의실');
  await shot('quick');
  await page.click('.pop >> text=저장');
  await same(['01-08T14:15~01-08T16:00 외부 미팅']);
  assert.equal((await call({ cmd: 'load', from: '2027-01-01', to: '2027-02-01' })).events[0].location, '3층 회의실');
  // 월 보기에서 N: 창이 오늘 칸을 가리지 않는다
  await page.keyboard.press('m');
  await page.waitForTimeout(600);
  await page.keyboard.press('n');
  await page.waitForTimeout(400);
  const [p, c] = await page.evaluate(() => ['.pop', '[data-cell="2027-01-06"]'].map((q) => document.querySelector(q).getBoundingClientRect().toJSON()));
  assert.ok(p.left >= c.right || p.right <= c.left, '팝오버가 오늘 칸을 가림');
});

test('장소: 전에 쓴 장소를 골라 넣고, 설정에서 끈다', async ({ page, open, add, call, until, shot }) => {
  const load = () => call({ cmd: 'load', from: '2027-01-01', to: '2027-02-01' });
  await add('가', '04T10:00', '04T11:00', { location: '본관 2층 회의실' });
  await add('나', '05T10:00', '05T11:00', { location: '3층 회의실' });
  await add('다', '06T10:00', '06T11:00', { location: '3층 회의실' });
  await open();
  const names = () => page.locator('.plc button').allInnerTexts();
  await page.click('.fab');
  await page.keyboard.type('팀 회의');
  await page.click('.pop [aria-label="장소"]');
  // 많이 쓴 것부터
  await until(async () => assert.deepEqual(await names(), ['3층 회의실', '본관 2층 회의실']));
  await shot('place-pop');
  await page.fill('.pop [aria-label="장소"]', '본');
  await until(async () => assert.deepEqual(await names(), ['본관 2층 회의실']));
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
  // 고르는 Enter로 저장되지 않는다
  assert.equal(await page.inputValue('.pop [aria-label="장소"]'), '본관 2층 회의실');
  assert.equal((await names()).length, 0);
  // 목록에 없는 장소는 그대로 적고 Enter로 저장한다
  await page.fill('.pop [aria-label="장소"]', '3층');
  await until(async () => assert.equal((await names()).length, 1));
  await page.keyboard.press('Enter');
  await until(async () => assert.equal((await load()).events.find((e) => e.title === '팀 회의').location, '3층'));
  await page.waitForTimeout(400);
  await page.keyboard.press('n');
  await page.click('.pop >> text=자세히');
  await page.waitForTimeout(450);
  await page.click('#ed-place');
  await until(async () => assert.equal((await names()).length, 3));
  await shot('place-edit');
  // Esc는 목록만 닫는다
  await page.keyboard.press('Escape');
  await until(async () => assert.equal((await names()).length, 0));
  assert.equal(await page.locator('.sheet[open]').count(), 1);
  await page.click('.sheet [aria-label="닫기"]');
  await page.waitForTimeout(450);
  await page.click('.top [aria-label="설정"]');
  await page.click('.nav >> text=달력');
  await page.click('text=전에 쓴 장소 자동완성');
  await until(async () => assert.equal((await load()).settings.places, false));
  await page.waitForTimeout(300);
  await shot('place-set');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(450);
  await page.click('.fab');
  await page.click('.pop [aria-label="장소"]');
  await page.waitForTimeout(300);
  assert.equal((await names()).length, 0);
});

test('겹친 일정과 짧은 일정', async ({ page, open, add, drag, center, spot, same, shot }) => {
  await add('설계 문서 작성', '05T10:00', '05T12:00', { category_id: 'todo' });
  await add('고객사 화상 미팅', '05T10:30', '05T11:30');
  await add('인터뷰 면접관', '05T11:00', '05T12:00', { category_id: 'base' });
  await add('스탠드업', '07T09:30', '07T09:45');
  await open();
  await shot('overlap');
  // 제목이 잘리지 않고, 제목의 가운데를 누르면 그 일정이 잡힌다
  for (const t of ['설계 문서 작성', '고객사 화상 미팅', '인터뷰 면접관', '스탠드업']) {
    const ok = await page.evaluate((t) => {
      const b = [...document.querySelectorAll('.tb b')].find((b) => b.textContent === t), r = b.getBoundingClientRect();
      const mid = document.elementFromPoint(r.left + r.width / 2, r.top + 8);
      return [b.scrollWidth <= b.clientWidth + 1, b.contains(mid)];
    }, t);
    assert.deepEqual(ok, [true, true], t);
  }
  const s = await center('.tb:has-text("스탠드업")');
  assert.ok(s.bottom - s.top >= 22, `높이 ${s.bottom - s.top}`);
  // 가운데보다 아래를 잡아도 길이가 아니라 위치가 바뀐다
  const y = s.top + (s.bottom - s.top) * 0.6, b = await spot('2027-01-08', 14);
  await drag({ x: s.x, y }, { x: b.x, y: b.y + (y - (await spot('2027-01-07', 9.5)).y) });
  await same(['01-08T14:00~01-08T14:15 스탠드업'], '2027-01-07', '2027-01-09');
});

test('시작을 옮기면 종료도 따라간다', async ({ page, open, add, same }) => {
  await add('긴 회의', '05T22:00', '06T01:00');
  await open();
  await page.click('.ev[data-k]');
  await page.click('.pop >> text=편집');
  await page.waitForTimeout(450);
  await page.fill('#ed-start', '2027-01-07');
  await page.fill('.sheet [aria-label="시작 시각"]', '09:15');
  await page.click('.sheet .btn.k');
  await same(['01-07T09:15~01-07T12:15 긴 회의']);
});

test('월 보기: 여러 날 띠, 더 보기, 옮기기', async ({ page, open, add, drag, center, same, shot }) => {
  await add('출장', '07T00:00', '13T00:00', { all_day: true, category_id: 'due' });
  for (let i = 0; i < 7; i++) await add(`일정 ${i}`, `20T${10 + i}:00`, `20T${11 + i}:00`, { category_id: ['base', 'todo', 'meet'][i % 3] });
  await add('점심', '14T12:00', '14T13:00');
  await open();
  await page.keyboard.press('m');
  await page.waitForTimeout(600);
  assert.equal(await page.locator('.chip:has-text("출장")').count(), 2);
  assert.match(await page.innerText('.more'), /\d개 더/);
  await shot('month');
  await drag(await center('.chip:has-text("점심")'), await center('[data-cell="2027-01-22"]'), () => shot('month-drag'));
  // 띠의 뒷부분을 잡고 하루 옮기면 전체가 하루 옮겨진다
  await page.waitForTimeout(600);
  await drag(await center('.chip:has-text("출장") >> nth=1'), { x: (await center('[data-cell="2027-01-13"]')).x, y: (await center('[data-cell="2027-01-13"]')).y });
  await same(['01-22T12:00~01-22T13:00 점심'], '2027-01-22', '2027-01-23');
  // 더 보기는 월 보기에 머문 채 그날의 일정을 모두 보여준다
  const hidden = parseInt(await page.innerText('.more'));
  await page.click('.more');
  await page.waitForTimeout(400);
  assert.equal(await page.locator('.mol .lr').count(), 7);
  assert.ok(hidden > 1);
  assert.match(await page.innerText('#title'), /1월/);
  await shot('more');
  await page.click('.mol .lr:has-text("일정 6")');
  assert.equal(await page.innerText('.pop h3'), '일정 6');
  await page.keyboard.press('Escape');
  await page.click('.more');
  await page.click('.pop >> text=하루 보기');
  await page.waitForTimeout(500);
  assert.match(await page.innerText('#title'), /20일/);
  await shot('day');
});

test('휴지통: 복원과 바로 삭제', async ({ page, open, add, same, call, until, shot }) => {
  for (const t of ['하나', '둘']) {
    const id = await add(t, '05T10:00', '05T11:00');
    await call({ cmd: 'delete_event', id, date: '2027-01-05', scope: 'all' });
  }
  await open();
  await page.click('text=삭제된 일정 2개');
  await page.waitForTimeout(450);
  await shot('trash');
  await page.click('[aria-label="하나 복원"]');
  await same(['01-05T10:00~01-05T11:00 하나']);
  await page.waitForTimeout(300);
  await page.click('[aria-label="둘 바로 삭제"]');
  await page.click('text=되돌릴 수 없음, 삭제');
  await until(async () => assert.equal((await call({ cmd: 'load', from: '2027-01-01', to: '2027-01-02' })).trash.length, 0));
  await page.waitForSelector('text=삭제된 일정이 없습니다');
});

test('카테고리: 추가, 이름, 색, 순서, 삭제, 숨기기', async ({ page, open, add, call, until, shot }) => {
  await add('회의 일정', '05T10:00', '05T11:00');
  await open();
  const names = async () => (await call({ cmd: 'load', from: '2027-01-01', to: '2027-02-01' })).categories.map((c) => c.name).join();
  await page.click('[aria-label="카테고리 추가"]');
  await page.waitForSelector('#cat-name');
  await page.waitForTimeout(400);
  await page.keyboard.type('외근');
  await until(async () => assert.equal(await names(), '기본,할 일,마감,회의,외근'));
  await page.click('.dt [aria-label="색 #c73a8c"]');
  await page.click('[aria-label="위로"]');
  await until(async () => assert.equal(await names(), '기본,할 일,마감,외근,회의'));
  await shot('categories');
  await page.click('.ls >> text=회의');
  await page.click('text=카테고리 삭제');
  await until(async () => assert.equal(await names(), '기본,할 일,마감,외근'));
  await page.click('#snack >> text=되돌리기');
  await until(async () => assert.equal(await names(), '기본,할 일,마감,외근,회의'));
  await page.click('.wide [aria-label="닫기"]');
  await page.waitForTimeout(400);
  await page.uncheck('.row:has-text("회의") .ck');
  await until(async () => assert.equal(await page.locator('.ev[data-k]').count(), 0));
});

test('환경설정이 저장되고 다시 열어도 유지된다', async ({ page, open, add, call, until, shot }) => {
  await add('회의 일정', '05T10:00', '05T11:00');
  await add('교육', '07T00:00', '09T00:00', { all_day: true, category_id: 'todo' });
  await open();
  await shot('week');
  await page.click('[aria-label="설정"]');
  await page.waitForTimeout(450);
  await shot('settings');
  // 디자인의 모든 항목이 스크롤 없이 보인다
  assert.equal(await page.locator('.pane').evaluate((e) => e.scrollHeight - e.clientHeight), 0);
  for (const t of ['다크', '채움', '최소', '달력', '촘촘', '일요일', '숨김', '디자인']) if (t === '달력' || t === '디자인') { await page.click(`.nav >> text=${t}`); if (t === '디자인') await shot('settings-grid'); } else await page.click(`.pane button:has(:text-is("${t}")), .pane .seg button:text-is("${t}")`);
  await page.click('.pane [aria-label="색 #0c7d79"]');
  await until(async () => {
    const { settings: s } = await call({ cmd: 'load', from: '2027-01-01', to: '2027-01-02' });
    assert.deepEqual([s.theme, s.shape, s.density, s.first_day, s.weekend, s.motion, s.accent], ['dark', 'solid', 'tight', 0, false, false, '#0c7d79']);
  });
  await shot('settings-dark');
  await open();
  assert.equal(await page.locator('[data-col]').count(), 5);
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(15, 15, 15)');
  await shot('week-dark');
});

test('테마를 바꾸면 색과 모양이 함께 바뀌고 유지된다', async ({ page, open, add, call, until, shot }) => {
  for (const [i, [t, a, b, c]] of [['팀 회의', '04T10:00', '04T11:30', 'meet'], ['설계 문서', '05T13:00', '05T15:00', 'base'], ['제출', '06T11:00', '06T12:00', 'due'], ['코드 리뷰', '07T14:00', '07T15:00', 'todo'], ['점심', '08T12:00', '08T13:00', 'base'], ['회식', '08T18:30', '08T20:00', 'meet']].entries()) await add(t, a, b, { category_id: c, body: i ? '' : '메모' });
  await add('교육', '07T00:00', '09T00:00', { all_day: true, category_id: 'todo' });
  await open();
  const set = async () => (await call({ cmd: 'load', from: '2027-01-01', to: '2027-01-02' })).settings;
  assert.deepEqual(await set().then((s) => [s.design, s.accent, s.shape]), ['minimal', '', 'bar']);
  const css = (k) => page.evaluate((k) => getComputedStyle(document.documentElement).getPropertyValue(k), k);
  const themes = page.locator('.themes .card');
  const n = await themes.count();
  assert.equal(n, 8);
  for (const mode of ['라이트', '다크']) for (let i = 0; i < n; i++) {
    await page.click('[aria-label="설정"]');
    await page.click(`.pane .seg button:text-is("${mode}")`);
    await themes.nth(i).click();
    await until(async () => assert.equal(await themes.nth(i).getAttribute('aria-pressed'), 'true'));
    if (i === 0) await shot(`themes-${mode}`);
    await page.click('.wide [aria-label="닫기"]');
    await page.waitForTimeout(700);
    await shot(`theme-${mode}-${i}`);
  }
  await until(async () => assert.deepEqual(await set().then((s) => [s.design, s.theme, s.shape]), ['contrast', 'dark', 'solid']));
  assert.equal(await css('--re'), '3px');
  // 강조색을 따로 고르면 그 색을 쓰고, 테마를 바꾸면 테마의 색으로 돌아간다
  await page.click('[aria-label="설정"]');
  await page.click('.pane [aria-label="색 #0c7d79"]');
  await until(async () => assert.equal(await css('--acc'), '#0c7d79'));
  await themes.nth(0).click();
  await until(async () => assert.deepEqual([await css('--acc'), (await css('--re')).trim(), (await set()).accent], ['#ededed', '5px', '']));
  await open();
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(15, 15, 15)');
});

test('백업하고 복원한다', async ({ page, open, add, same, shot }) => {
  await add('먼저', '05T10:00', '05T11:00');
  await open();
  await page.click('[aria-label="설정"]');
  await page.click('.nav >> text=백업');
  await page.click('text=지금 백업');
  await page.waitForSelector('text=백업했습니다');
  await add('나중', '05T12:00', '05T13:00');
  await shot('backup');
  await page.click('.tr.bk:has-text("직접") .btn');
  await page.click('text=지금 일정을 이 백업으로 바꾸기');
  await same(['01-05T10:00~01-05T11:00 먼저']);
});

test('빠르게 넘겨도 순서대로 멈추고, 단축키와 목록이 된다', async ({ page, open, add, until, shot }) => {
  await add('첫 일정', '08T10:00', '08T11:00');
  await open();
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight');
  await until(async () => assert.equal(await page.locator('[data-col="2027-02-17"]').count(), 1));
  await page.keyboard.press('t');
  await until(async () => assert.equal(await page.locator('[data-col="2027-01-06"]').count(), 1));
  await page.keyboard.press('l');
  await page.waitForSelector('.lr:has-text("첫 일정")');
  await shot('list');
  await page.click('.mini [aria-label="1월 20일 (수)"]');
  await page.waitForSelector('text=2주 동안 일정이 없습니다');
});

test('평일 반복을 끌면 그날만 옮긴다', async ({ page, open, add, drag, spot, same }) => {
  await add('스탠드업', '04T10:00', '04T11:00', { rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', repeat_until: '2027-01-06' });
  await open();
  await drag(await spot('2027-01-05', 10.5), await spot('2027-01-07', 13.5));
  await same(['01-04T10:00~01-04T11:00 스탠드업', '01-06T10:00~01-06T11:00 스탠드업', '01-07T13:00~01-07T14:00 스탠드업']);
  assert.equal(await page.locator('dialog[open]').count(), 0);
});

test('좁은 창', async ({ page, open, add, shot }) => {
  await add('회의 일정', '06T10:00', '06T11:00');
  await open();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await shot('small');
  await page.click('[aria-label="캘린더 목록 열기"]');
  await page.waitForTimeout(400);
  await page.click('.mini [aria-label="1월 7일 (목)"]');
  await page.waitForSelector('[data-col="2027-01-07"]');
  await page.click('[aria-label="설정"]');
  await page.waitForTimeout(400);
  await shot('small-settings');
}, { width: 480, height: 760 });

/** 화면에서 그린 PNG를 클립보드에 넣고 Ctrl+V 한 것과 같은 이벤트를 보낸다. */
const paste = (page, { png, ...data }) => page.evaluate(async ([png, data]) => {
  const t = new DataTransfer();
  for (const [k, v] of Object.entries(data)) t.setData(k, v);
  if (png) {
    const c = new OffscreenCanvas(480, 200), g = c.getContext('2d');
    g.fillStyle = png; g.fillRect(0, 0, 480, 200); g.fillStyle = '#fff'; g.font = '40px sans-serif'; g.fillText('capture', 30, 110);
    t.items.add(new File([await c.convertToBlob()], 'image.png', { type: 'image/png' }));
  }
  document.querySelector('.ed').dispatchEvent(new ClipboardEvent('paste', { clipboardData: t, bubbles: true, cancelable: true }));
}, [png, data]);
const compose = async (page) => {
  await page.keyboard.press('n');
  await page.click('.pop >> text=자세히');
  await page.waitForTimeout(450);
  await page.fill('.sheet [aria-label="일정 제목"]', '본문 시험');
  await page.click('.sheet .ed');
};
const bodyOf = async (call) => JSON.parse((await call({ cmd: 'load', from: '2027-01-01', to: '2027-02-01' })).events[0].body);
const loaded = (page, sel) => page.waitForFunction((s) => { const i = document.querySelector(s); return i?.complete && i.naturalWidth === 480; }, sel);

test('본문: 마크다운 입력, 캡처 붙여넣기, 크기 조절, 다시 열기', async ({ page, open, call, shot, until, center, drag }) => {
  await open();
  await compose(page);
  for (const [text, end] of [['# 안건', 'Enter'], ['- 첫째', 'Enter'], ['둘째', 'Enter'], ['', 'Enter'], ['[ ] 확인하기', 'Enter'], ['', 'Enter'], ['**중요** 내용', 'Enter']]) {
    await page.keyboard.type(text);
    await page.keyboard.press(end);
  }
  await paste(page, { png: '#1f6fe0' });
  await loaded(page, '.ed img');
  await page.keyboard.type('그림 아래');
  await page.hover('.ed img');
  const h = await center('.ed [data-resize-handle=bottom-right]');
  await drag(h, { x: h.x - 200, y: h.y - 83 });
  await shot('rich');
  await page.check('.ed li input');
  await page.click('.sheet .btn.k');
  await until(async () => {
    const body = await bodyOf(call);
    assert.deepEqual(body.content.map((n) => n.type), ['heading', 'bulletList', 'taskList', 'paragraph', 'image', 'paragraph']);
    assert.match(body.content[4].attrs.src, /^asset:\/\/[0-9a-f]{64}$/);
    assert.ok(body.content[4].attrs.width < 420, `너비 ${body.content[4].attrs.width}`);
    assert.equal(body.content[2].content[0].attrs.checked, true);
  });
  await open();
  await page.click('.ev[data-k]');
  await loaded(page, '.pop img');
  await shot('rich-pop');
  await page.click('.pop >> text=편집');
  await loaded(page, '.ed img');
  await page.waitForTimeout(400);
  // 고친 것이 없으면 묻지 않고 닫힌다
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  assert.equal(await page.locator('dialog[open]').count(), 0);
});

test('본문: 여러 곳에서 복사한 내용 붙여넣기', async ({ page, open, until, shot }) => {
  await open();
  await compose(page);
  const kinds = () => page.evaluate(() => [...document.querySelector('.ed').children].map((n) => n.className.includes?.('tableWrapper') ? 'TABLE' : n.tagName + (n.dataset.type ?? '')).join());
  const clear = async () => { await page.click('.ed'); await page.keyboard.press('Control+a'); await page.keyboard.press('Delete'); };
  await paste(page, { 'text/plain': '## 결정\n\n- [x] 승인\n- [ ] 공지\n\n| 이름 | 값 |\n| --- | --- |\n| 가 | 1 |' });
  await until(async () => assert.match(await kinds(), /^H2,ULtaskList,TABLE/));
  await shot('paste-md');
  await clear();
  // 엑셀: 표와 함께 그림도 들어 있지만 표로 넣는다
  await paste(page, { png: '#2a8040', 'text/plain': '가\t나', 'text/html': '<table><tr><td>가</td><td>나</td></tr></table>' });
  await until(async () => assert.match(await kinds(), /^TABLE/));
  assert.equal(await page.locator('.ed img').count(), 0);
  await clear();
  // 웹 페이지: 주소만 있는 이미지는 빼고 알려 준다. 이미지 데이터가 있으면 저장한다
  const dot = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  await paste(page, { 'text/html': `<p onclick="alert(1)">글</p><img src="https://example.com/a.png"><img src="data:image/png;base64,${dot}"><script>alert(1)</script>` });
  await page.waitForSelector('text=이미지 1개를 넣지 못했습니다');
  await until(async () => assert.equal(await page.locator('.ed img[data-asset]').count(), 1));
  await clear();
  // 브라우저에서 '이미지 복사'
  await paste(page, { png: '#d92d20', 'text/html': '<img src="https://example.com/a.png">' });
  await loaded(page, '.ed img');
  await clear();
  await paste(page, { 'text/plain': '2027. 1. 5 일정' });
  assert.equal(await page.innerHTML('.ed'), '<p>2027. 1. 5 일정</p>');
  await clear();
  await page.keyboard.type('2027. 1. 6 회의');
  assert.equal(await page.innerHTML('.ed'), '<p>2027. 1. 6 회의</p>');
});

test('본문: 저장을 바로 눌러도 이미지가 빠지지 않고, 큰 이미지는 거절한다', async ({ page, open, call, until }) => {
  await open();
  await compose(page);
  await page.evaluate(() => {
    const t = new DataTransfer();
    t.items.add(new File([new Uint8Array(11 << 20)], 'big.png', { type: 'image/png' }));
    document.querySelector('.ed').dispatchEvent(new ClipboardEvent('paste', { clipboardData: t, bubbles: true, cancelable: true }));
  });
  await page.waitForSelector('text=10MB까지');
  await paste(page, { png: '#7a4fd0' });
  await page.evaluate(() => document.querySelector('.sheet form').requestSubmit());
  await until(async () => assert.equal((await bodyOf(call)).content.some((n) => n.type === 'image'), true));
}, undefined, /400/);

test('예전 메모는 고치기 전까지 그대로 둔다', async ({ page, open, add, call, shot }) => {
  await add('예전', '05T10:00', '05T11:00', { body: '첫 줄\n둘째 줄' });
  await open();
  const body = async () => (await call({ cmd: 'load', from: '2027-01-01', to: '2027-02-01' })).events[0].body;
  await page.click('.ev[data-k]');
  assert.equal(await page.locator('.pop .rt p').count(), 2);
  await shot('memo');
  await page.click('.pop >> text=편집');
  await page.waitForTimeout(450);
  await page.fill('.sheet [aria-label="일정 제목"]', '제목만');
  await page.click('.sheet .btn.k');
  await page.waitForSelector('.ev:has-text("제목만")');
  assert.equal(await body(), '첫 줄\n둘째 줄');
});

test('템플릿: 불러와 만들고, 덧붙이고, 저장한다', async ({ page, open, call, until, same, shot }) => {
  await open();
  await page.keyboard.press('n');
  await choose(page, '.pop [aria-label^="템플릿"]', '주간보고');
  assert.equal(await page.inputValue('.pop .big'), '주간보고 1/6');
  await choose(page, '.pop [aria-label^="템플릿"]', '회의록');
  assert.equal(await page.inputValue('.pop .big'), '회의 1/6');
  await shot('tpl-pop');
  await page.click('.pop >> text=저장');
  await same(['01-06T10:00~01-06T11:00 회의 1/6']);
  await page.waitForTimeout(500);
  await page.click('.ev[data-k]');
  await page.click('.pop >> text=편집');
  await page.waitForTimeout(450);
  await shot('tpl-editor');
  await choose(page, '.sheet [aria-label^="템플릿 불러오기"]', '업무 요청');
  await page.click('.sheet >> text=템플릿으로 저장');
  await page.waitForSelector('text=템플릿을 저장했습니다');
  await page.click('.sheet .btn.k');
  await until(async () => {
    const d = await call({ cmd: 'load', from: '2027-01-01', to: '2027-02-01' }), text = d.events[0].body;
    assert.ok(text.includes('안건') && text.includes('완료 기준'));
    assert.equal(d.events[0].category_id, 'meet');
    assert.equal(d.templates.at(-1).body, text);
  });
});

test('템플릿 관리: 추가, 고치기, 복제, 삭제, 일정 만들기', async ({ page, open, call, until, shot }) => {
  await open();
  const list = async () => (await call({ cmd: 'load', from: '2027-01-01', to: '2027-02-01' })).templates;
  await page.click('[aria-label="설정"]');
  await page.click('.nav >> text=템플릿');
  await page.waitForTimeout(450);
  await shot('templates');
  await page.click('text=템플릿 추가');
  await page.waitForTimeout(300);
  await page.keyboard.type('점검');
  await page.fill('#tpl-title', '{날짜} 점검');
  await choose(page, '#tpl-min', '1시간 30분');
  await page.click('.dt .ed');
  await page.keyboard.type('- 전원');
  await until(async () => { const t = (await list()).at(-1); assert.deepEqual([t.name, t.title, t.minutes, t.body.includes('전원')], ['점검', '{날짜} 점검', 90, true]); });
  await page.click('.act >> text=복제');
  await until(async () => assert.equal((await list()).at(-1).name, '점검 사본'));
  await page.click('.ls >> text=점검 사본');
  await page.click('.act >> text=삭제');
  await until(async () => assert.equal((await list()).length, 4));
  await page.click('.ls >> text="점검"');
  await page.waitForTimeout(400);
  await shot('templates-snack');
  await page.click('text=이 템플릿으로 일정 만들기');
  await page.waitForTimeout(500);
  assert.equal(await page.inputValue('.sheet .big'), '1/6 점검');
  assert.equal(await page.inputValue('.sheet [aria-label="종료 시각"]'), '11:30');
  assert.match(await page.innerText('.sheet .ed'), /전원/);
});

test('기록: 바로 쓰고, 저절로 저장하고, 반복 일정은 그날만 적는다', async ({ page, open, add, call, same, until, shot }) => {
  await add('주간 회의', '04T10:00', '04T11:00', { rrule: 'FREQ=WEEKLY', repeat_until: '2027-01-11' });
  await open();
  const all = async () => (await call({ cmd: 'load', from: '2027-01-01', to: '2027-02-01' })).events;
  await page.click('.ev[data-k]');
  await page.click('.pop >> text=기록 추가');
  await page.waitForTimeout(450);
  // 누르지 않아도 바로 쓸 수 있다
  await page.keyboard.press('Alt+t');
  await page.keyboard.type('안건 공유');
  await page.keyboard.press('Alt+t');
  await page.keyboard.type('결정: 다음 주 배포');
  await until(async () => assert.match((await all())[0].body, /다음 주 배포/));
  await page.waitForSelector('.note >> text=저장됨');
  await shot('note');
  assert.equal(await page.innerText('.note .ed p >> nth=0'), '10:00 안건 공유');
  // 마지막 글자를 치자마자 닫아도 빠지지 않는다
  await page.keyboard.type('!!');
  await page.keyboard.press('Escape');
  await until(async () => assert.equal(await page.locator('dialog[open]').count(), 0));
  const list = await all();
  assert.deepEqual(list.map((e) => [e.date, /배포!!/.test(e.body), !!e.rrule]), [['2027-01-04', true, false], ['2027-01-11', false, true]]);
  await until(async () => assert.equal(await page.locator('.nt').count(), 1));
  await shot('note-week');
  // 두 번 누르면 바로 열리고, 쓴 것은 한 번에 되돌린다
  await page.dblclick('.ev[data-k]');
  await page.waitForTimeout(450);
  assert.match(await page.innerText('.note .ed'), /배포!!/);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await until(async () => assert.deepEqual((await all()).map((e) => e.body), ['', '']));
});

test('일정요약: 기간, 고르기, 순서, 복사, 한 장 인쇄, 저장', async ({ page, open, add, call, until, shot }) => {
  const p = (...lines) => JSON.stringify({ type: 'doc', content: lines.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })) });
  await add('팀 회의', '04T10:00', '04T11:30', { body: p('일정 확정', '담당 나눔', '예산 검토', '넷째 줄'), location: '3층' });
  await add('설계 문서', '05T13:00', '05T15:00', { category_id: 'base' });
  await add('점심', '05T12:00', '05T13:00', { category_id: 'base' });
  await add('교육', '07T00:00', '09T00:00', { all_day: true, category_id: 'todo' });
  await add('지난주 일', '01T10:00', '01T11:00');
  await add('다음 주 일', '12T10:00', '12T11:00');
  await open();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.keyboard.press('r');
  await page.waitForTimeout(450);
  const text = () => page.innerText('.pap .rt');
  await until(async () => assert.match(await text(), /2027년 1주차 주간 요약 \(1\/4~1\/10\)/));
  assert.match(await text(), /4건 4시간 30분 \(기본 3시간, 회의 1시간 30분\)/);
  assert.match(await text(), /예산 검토\s+외 1줄/);
  await page.click('.it:has-text("점심")');
  await until(async () => assert.doesNotMatch(await text(), /점심/));
  const order = async () => (await text()).match(/팀 회의|설계 문서|교육/g).join();
  assert.equal(await order(), '팀 회의,설계 문서,교육');
  await shot('report');
  await page.click('[aria-label^="시간 순서"]');
  await until(async () => assert.equal(await order(), '교육,설계 문서,팀 회의'));
  await page.click('.prv >> text="복사"');
  await page.waitForSelector('text=서식까지 복사했습니다');
  await page.waitForTimeout(350);
  assert.ok(await page.evaluate(() => document.querySelector('#snack').getBoundingClientRect().bottom <= document.querySelector('.prv .ft').getBoundingClientRect().top + 8), '안내가 버튼을 가림');
  const clip = await page.evaluate(async () => { const [c] = await navigator.clipboard.read(); return Promise.all(['text/html', 'text/plain'].map(async (t) => (await c.getType(t)).text())); });
  assert.match(clip[0], /<h1>.*주간 요약/); assert.match(clip[1], /^# 2027년 1주차/);
  // 기간을 직접 고른다
  await page.click('.wkp >> text=날짜');
  await page.fill('.rp [aria-label="종료 날짜"]', '1/12');
  await until(async () => assert.match(await text(), /2027년 1\/4~1\/12 일정 요약[^]*다음 주 일/));
  await page.waitForTimeout(300);
  await shot('report-days');
  // 주차로 돌아오면 그 날짜가 든 주를 모두 고른다
  await page.click('.wkp >> text=주차');
  await until(async () => assert.match(await text(), /2027년 1~2주차 주간 요약 \(1\/4~1\/17\)/));
  await page.waitForTimeout(300);
  await shot('report-weeks');
  await choose(page, '.rp [aria-label^="마지막 주차"]', '2027년 1주차');
  await until(async () => assert.match(await text(), /2027년 1주차 주간 요약/));
  await page.click('[aria-label="이전 주"]');
  await until(async () => assert.match(await text(), /지난주 일/));
  // 많아도 한 장에 들어간다
  for (let i = 0; i < 45; i++) await add(`일정 ${i}`, `${11 + (i % 5)}T${10 + (i % 8)}:00`, `${11 + (i % 5)}T${11 + (i % 8)}:00`);
  await choose(page, '.rp [aria-label^="시작 주차"]', '2027년 2주차');
  await until(async () => assert.match(await text(), /46건/));
  await page.waitForTimeout(300);
  const pdf = (await page.pdf({ preferCSSPageSize: true })).toString('latin1');
  assert.equal(pdf.match(/\/Type\s*\/Page\b/g).length, 1);
  if (shots) await page.pdf({ path: join(shots, 'report.pdf'), preferCSSPageSize: true });
  await page.click('text=일정으로 저장');
  await page.waitForSelector('.note[open] h1:has-text("2027년 2주차")');
  await until(async () => assert.equal((await call({ cmd: 'load', from: '2027-01-06', to: '2027-01-07' })).events.some((e) => /2주차 주간 요약/.test(e.title)), true));
});

test('날짜와 시각 칸: 직접 입력, 고르기, 자판', async ({ page, open, same, shot, until }) => {
  await open();
  await page.keyboard.press('n');
  await page.click('.pop >> text=자세히');
  await page.waitForTimeout(450);
  await page.fill('.sheet .big', '점검');
  await page.click('#ed-start');
  await shot('date');
  await page.click('.pk [aria-label="1월 8일 (금)"]');
  assert.equal(await page.inputValue('#ed-start'), '1월 8일 (금)');
  await page.fill('.sheet [aria-label="시작 시각"]', '오후 2시 반');
  await page.click('.sheet [aria-label="종료 시각"]');
  assert.equal(await page.inputValue('.sheet [aria-label="시작 시각"]'), '14:30');
  await shot('time');
  await page.click('.pk [role=option]:has-text("1시간 30분")');
  // 열린 목록만 닫고 창은 그대로 둔다
  await page.click('#ed-rule');
  await page.keyboard.press('Escape');
  await until(async () => assert.equal(await page.locator('.pk').count(), 0));
  assert.equal(await page.locator('.sheet[open]').count(), 1);
  assert.equal(await page.locator('text=저장하지 않은').count(), 0);
  await page.keyboard.press('Enter'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
  assert.match(await page.innerText('#ed-rule'), /매일/);
  await page.fill('[aria-label^="반복 종료일"]', '없는 날');
  await page.click('.sheet .big');
  assert.equal(await page.inputValue('[aria-label^="반복 종료일"]'), '');
  await page.fill('[aria-label^="반복 종료일"]', '0109');
  await page.click('.sheet .btn.k');
  await same(['01-08T14:30~01-08T16:00 점검', '01-09T14:30~01-09T16:00 점검']);
});

test('할 일: 추가, 끌어서 배정, 끝내기, 고치기, 삭제', async ({ page, open, call, spot, drag, center, shot, until, same }) => {
  const tasks = async () => (await call({ cmd: 'load', from: '2027-01-01', to: '2027-02-01' })).tasks;
  const is = (want) => until(async () => assert.deepEqual((await tasks()).map((t) => [t.title, t.due, t.start, !!t.done_at]).sort(), want.sort()));
  await open();
  await page.click('[aria-label="할 일"]');
  for (const t of ['금요일까지 보고서 제출', '책상 정리', '어제까지 회신', '내일 오후 2시 자료 조사']) {
    await page.fill('[aria-label="할 일 추가"]', t);
    await page.keyboard.press('Enter');
    await page.waitForFunction((n) => document.querySelectorAll('#tasks .tk').length === n, ['금요일까지 보고서 제출', '책상 정리', '어제까지 회신', '내일 오후 2시 자료 조사'].indexOf(t) + 1);
  }
  await is([['보고서 제출', '2027-01-08', null, false], ['책상 정리', null, null, false], ['회신', '2027-01-05', null, false], ['자료 조사', null, '2027-01-07T14:00', false]]);
  assert.equal(await page.innerText('.ib em'), '1');
  await shot('tasks');
  // 목록에서 시간표로 끌면 그 시간에 배정된다
  await drag(await center('.tk:has-text("책상 정리") button'), await spot('2027-01-06', 11.05));
  await is([['보고서 제출', '2027-01-08', null, false], ['책상 정리', null, '2027-01-06T11:00', false], ['회신', '2027-01-05', null, false], ['자료 조사', null, '2027-01-07T14:00', false]]);
  // 달력 안에서도 종일 칸과 시간표를 오간다
  await drag(await center('#cal .ev:has-text("보고서 제출")'), await spot('2027-01-08', 15.05));
  await until(async () => assert.equal((await tasks()).find((t) => t.title === '보고서 제출').start, '2027-01-08T15:00'));
  await shot('tasks-cal');
  // 달력의 동그라미로 끝낸다
  await page.click('#cal .ev:has-text("책상 정리") .tick');
  await until(async () => assert.ok((await tasks()).find((t) => t.title === '책상 정리').done_at));
  await until(async () => assert.equal(await page.locator('#cal .ev.dn').count(), 1));
  assert.equal(await page.locator('.pop[open], .pop:popover-open').count(), 0);
  // 일정요약에도 끝낸 일과 남은 일이 나뉘어 들어간다
  await page.keyboard.press('r');
  await page.waitForSelector('.rp .rt >> text=✓ 책상 정리');
  await page.waitForSelector('.rp .rt >> text=□ 보고서 제출');
  await shot('report-tasks');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  // 눌러서 고친다
  await page.click('.tk:has-text("자료 조사") button');
  await page.fill('.pop [aria-label="할 일"]', '자료 정리');
  await page.click('.pop [aria-label="기한"]');
  await page.click('.pk [aria-label="1월 8일 (금)"]');
  await shot('task-form');
  await page.click('.pop >> text=저장');
  await until(async () => assert.equal((await tasks()).find((t) => t.title === '자료 정리').due, '2027-01-08'));
  // 기록도 남길 수 있다
  await page.waitForTimeout(400);
  await page.click('.tk:has-text("회신") button');
  await page.click('.pop >> text=기록');
  await page.waitForTimeout(450);
  await page.keyboard.type('메일로 보냄');
  await until(async () => assert.match((await tasks()).find((t) => t.title === '회신').body, /메일로 보냄/));
  await page.click('.note >> text=닫기');
  await page.waitForTimeout(400);
  await page.click('.tk:has-text("회신") button');
  await page.click('.pop >> text=삭제');
  await until(async () => assert.equal((await tasks()).length, 3));
  const bin = (await call({ cmd: 'load', from: '2027-01-01', to: '2027-02-01' })).trash;
  assert.match(bin[0].id, /^task:/);
  await page.keyboard.press('Control+z');
  await until(async () => assert.equal((await tasks()).length, 4));
  await same([]);
}, { width: 1480, height: 900 });

test('빠른 입력과 검색', async ({ page, open, add, call, same, shot, until }) => {
  await add('예산 회의', '20T10:00', '20T11:00', { location: '3층', body: JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '마케팅 비용을 줄이기로 결정' }] }] }) });
  await open();
  await page.keyboard.press('Control+k');
  await shot('find-empty');
  await page.keyboard.type('내일 오후 3시 팀 회의 #회의');
  assert.match(await page.innerText('.find [aria-selected=true]'), /일정 만들기: 팀 회의\s+내일.*15:00~16:00/);
  await shot('find-make');
  await page.keyboard.press('Enter');
  await same(['01-07T15:00~01-07T16:00 팀 회의', '01-20T10:00~01-20T11:00 예산 회의']);
  await page.keyboard.press('Control+k');
  await page.keyboard.type('금요일까지 견적서');
  assert.match(await page.innerText('.find [aria-selected=true]'), /할 일 추가: 견적서/);
  await page.keyboard.press('Enter');
  await page.waitForSelector('.tk:has-text("견적서")');
  // 본문에 적은 말로 찾아 그날로 간다
  await page.keyboard.press('Control+k');
  await page.keyboard.type('마케팅 비용');
  await page.waitForSelector('.find [aria-selected=true]:has-text("예산 회의")');
  await shot('find');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.pop:has-text("예산 회의")');
  await page.waitForSelector('[data-col="2027-01-20"]');
  await page.keyboard.press('Escape');
  await page.click('.srch');
  await page.keyboard.type('없는 것만 찾기');
  assert.equal(await page.locator('.find [role=option]').count(), 2);
  await page.keyboard.press('Enter');
  await until(async () => assert.equal(await page.inputValue('.sheet .big'), '없는 것만 찾기'));
});

test('알림: 일정과 설정에서 바꾼다', async ({ page, open, add, call, shot, until }) => {
  await add('점검', '06T14:00', '06T15:00');
  await open();
  await page.click('#cal .ev:has-text("점검")');
  await page.click('.pop >> text=편집');
  await page.waitForTimeout(400);
  assert.match(await page.innerText('.sheet [aria-label^="알림"]'), /10분 전/);
  await choose(page, '.sheet [aria-label^="알림"]', '1시간 전');
  await page.click('.sheet >> text=공유하지 않음');
  await shot('remind');
  await page.click('.sheet .btn.k');
  await until(async () => {
    const e = (await call({ cmd: 'load', from: '2027-01-01', to: '2027-02-01' })).events[0];
    assert.deepEqual([e.remind, e.private], [60, true]);
  });
  await page.click('[aria-label="설정"]');
  await page.click('.nav >> text="알림"');
  await choose(page, '[aria-label^="종일 일정 알림"]', '전날 오후 6시');
  await choose(page, '[aria-label^="빠른 입력 단축키"]', '쓰지 않음');
  await shot('set-alert');
  await until(async () => {
    const s = (await call({ cmd: 'load', from: '2027-01-01', to: '2027-02-01' })).settings;
    assert.deepEqual([s.remind_day, s.hotkey, s.tray], [360, '', true]);
  });
});

test('구독: 친구를 맺고, 골라서 구독하고, 끝낸다', async ({ page, open, call, peer, share, port, shot, until, drag, center, spot }) => {
  const you = await peer('이몽룡');
  // 서버의 날짜와 화면의 날짜가 다르므로 화면 날짜를 지나지 않은 일정으로 만든다
  const add = (title, h, more = {}) => you.call({ cmd: 'create_event', event: { category_id: 'meet', title, start: `2027-01-07T${h}:00`, end: `2027-01-07T${h + 1}:00`, ...more } });
  await add('제품 회의', 13, { location: '3층' });
  await add('비공개 면담', 15, { private: true });
  await add('개인 일', 16, { category_id: 'base' });
  await you.share({ cmd: 'open', category: 'meet', who: 'all', level: 'full' });
  await you.share({ cmd: 'open', category: 'base', who: 'some', level: 'busy' });
  await open();
  await page.click('[aria-label="구독 추가와 친구 관리"]');
  await page.fill('[aria-label="친구에게 보일 내 이름"]', '성춘향');
  await page.fill('[aria-label="친구의 주소"]', you.addr);
  await page.click('.shr form button');
  await page.waitForSelector('.pc.ask .code');
  const theirs = async () => (await you.share({ cmd: 'state' })).friends[0];
  const f = await theirs();
  assert.deepEqual([f.name, f.state, f.asked, f.code], ['성춘향', 'check', true, await page.innerText('.pc .code')]);
  await page.waitForTimeout(300);
  await shot('share-check');
  await page.click('text=번호가 같습니다');
  await page.waitForSelector('.pc:has-text("번호를 확인하면 이어집니다")');
  await you.share({ cmd: 'confirm', id: f.id });
  // 모두에게 공개한 것만 보이다가, 권한을 주면 하나 더 나타난다
  await page.waitForSelector('.cr:has-text("회의")', { timeout: 12000 });
  assert.equal(await page.locator('.cr:not(.all)').count(), 1);
  await you.share({ cmd: 'grant', friend: f.id, category: 'base', on: true });
  await page.waitForSelector('.cr >> nth=2', { timeout: 12000 });
  await page.click('.cr:has-text("회의") label');
  await page.waitForSelector('.cr:has-text("회의") .cp');
  await shot('share-friend');
  await page.click('dialog[open] [aria-label="닫기"]');
  await page.waitForTimeout(400);
  // 고른 것만 달력에 읽기 전용으로 보인다
  await until(async () => assert.deepEqual(await page.locator('#cal .ev.own b').allInnerTexts(), ['제품 회의']));
  await shot('share-cal');
  await drag(await center('#cal .ev.own:has-text("제품 회의")'), await spot('2027-01-06', 11));
  await page.waitForTimeout(300);
  assert.equal(await page.locator('[data-col="2027-01-07"] .ev.own').count(), 1);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await page.click('#cal .ev.own:has-text("제품 회의")');
  await page.waitForSelector('.pop:has-text("이몽룡, 회의")');
  assert.equal(await page.locator('.pop >> text=편집').count(), 0);
  await page.click('.pop >> text=내 일정으로 복사');
  await until(async () => assert.deepEqual((await call({ cmd: 'load', from: '2027-01-01', to: '2027-02-01' })).events.map((e) => [e.title, e.location]), [['제품 회의', '3층']]));
  // 숨기고 다시 보인다
  await page.click('.peer label');
  await until(async () => assert.equal(await page.locator('#cal .ev.own').count(), 0));
  await page.click('.peer label');
  await until(async () => assert.equal(await page.locator('#cal .ev.own').count(), 1));
  // 내 카테고리는 카테고리 설정에서 공개하고, 일부 공개는 친구를 고른다
  await page.click('[aria-label="설정"]');
  await page.click('.nav >> text=카테고리');
  await page.click('.ls >> text=회의');
  await page.click('[aria-label="공유"] >> text=일부 공개');
  await page.click('[aria-label="볼 수 있는 친구"] >> text=이몽룡');
  await until(async () => { const s = await share({ cmd: 'state' }); assert.deepEqual([s.open, s.friends[0].grants], [{ meet: { who: 'some', level: 'title' } }, ['meet']]); });
  await shot('share-category');
  await page.click('dialog[open] [aria-label="닫기"]');
  // 상대가 끊으면 사라진다
  await you.share({ cmd: 'remove_friend', id: f.id });
  await share({ cmd: 'sync' });
  // 화면은 3초마다 공유 상태를 읽는다
  await page.waitForFunction(() => !document.querySelector('.peer, #cal .ev.own'), null, { timeout: 8000 });
  assert.equal((await share({ cmd: 'state' })).friends[0].state, 'ended');
}, { width: 1360, height: 900 });

test('구독: 이름이 없으면 먼저 묻고 이어서 요청한다', async ({ page, open, peer, share, shot, until }) => {
  const you = await peer('이몽룡');
  await open();
  await page.click('[aria-label="설정"]');
  await page.click('.nav >> text=구독');
  await page.fill('[aria-label="친구의 주소"]', you.addr);
  await page.click('text="친구 요청"');
  await page.waitForSelector('[aria-label="내 이름"]');
  await shot('share-name');
  // Esc로 닫으면 설정은 그대로 있고 아무것도 보내지 않는다
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  assert.equal(await page.inputValue('[aria-label="친구의 주소"]'), you.addr);
  assert.equal((await share({ cmd: 'state' })).friends.length, 0);
  await page.click('text="친구 요청"');
  await page.keyboard.type('성춘향');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.pc.ask:has-text("이몽룡")');
  await until(async () => assert.equal((await you.share({ cmd: 'state' })).friends[0].name, '성춘향'));
  assert.equal(await page.inputValue('[aria-label="친구에게 보일 내 이름"]'), '성춘향');
  // 주소는 IPv4와 포트 하나만 보인다
  await share({ cmd: 'setup', on: true, port: 47999, name: '성춘향' });
  await page.waitForSelector('.my b', { timeout: 8000 });
  assert.match(await page.innerText('.my'), /^\d+\.\d+\.\d+\.\d+:47999\s+주소 복사\s+포트$/);
  await shot('share-addr');
}, { width: 1360, height: 900 });

test('구독: 연결되지 않으면 아이콘으로 알리고 설명은 툴팁에 둔다', async ({ page, open, peer, share, shot, until }) => {
  const you = await peer('개발팀 이몽룡 책임연구원');
  await you.call({ cmd: 'create_event', event: { category_id: 'meet', title: '제품 회의', start: '2027-01-07T10:00', end: '2027-01-07T11:00', location: '', body: '', all_day: false, rrule: null, repeat_until: null, remind: null, private: false } });
  await you.share({ cmd: 'open', category: 'meet', who: 'all', level: 'title' });
  await share({ cmd: 'setup', on: true, port: 48999, name: '성춘향' });
  await share({ cmd: 'request', addr: you.addr });
  const friend = async (s) => (await s({ cmd: 'state' })).friends[0];
  await share({ cmd: 'confirm', id: (await friend(share)).id });
  await you.share({ cmd: 'confirm', id: (await friend(you.share)).id });
  await until(async () => { await share({ cmd: 'sync' }); assert.equal((await friend(share)).calendars.length, 1); });
  const f = await friend(share);
  await share({ cmd: 'subscribe', friend: f.id, calendar: f.calendars[0].id, on: true });
  await share({ cmd: 'sync' });
  await open();
  await page.waitForSelector('.peer', { timeout: 8000 });
  const height = () => page.locator('.peer').evaluate((e) => e.getBoundingClientRect().height);
  const before = await height();
  assert.equal(await page.locator('.noc').count(), 0);
  you.stop();
  await page.waitForTimeout(300);
  await share({ cmd: 'sync' });
  await page.waitForSelector('.noc', { timeout: 15000 });
  assert.match(await page.getAttribute('.noc', 'title'), /^연결 안 됨\. .+ 받은 내용입니다$/);
  assert.equal(await height(), before);
  await shot('share-offline');
}, { width: 1360, height: 900 });

test('사이드바: 묶음을 접고, 많아도 스크롤이 생기지 않는다', async ({ page, open, peer, share, shot, until }) => {
  const names = ['이몽룡', '개발팀 변학도 책임연구원', '월매'];
  await share({ cmd: 'setup', on: true, port: 48998, name: '성춘향' });
  for (const name of names) {
    const you = await peer(name);
    for (const c of ['base', 'meet']) await you.share({ cmd: 'open', category: c, who: 'all', level: 'title' });
    const of = async (s, who) => (await s({ cmd: 'state' })).friends.find((x) => !who || x.name === who);
    await share({ cmd: 'request', addr: you.addr });
    await share({ cmd: 'confirm', id: (await of(share, name)).id });
    await you.share({ cmd: 'confirm', id: (await of(you.share)).id });
    await until(async () => { await share({ cmd: 'sync' }); assert.equal((await of(share, name)).calendars.length, 2); });
    const f = await of(share, name);
    for (const c of f.calendars) await share({ cmd: 'subscribe', friend: f.id, calendar: c.id, on: true });
  }
  await open();
  await page.waitForFunction(() => document.querySelectorAll('.peer').length === 6, null, { timeout: 8000 });
  await page.waitForTimeout(300);
  const heights = await page.locator('#side .fbody .row').evaluateAll((l) => [...new Set(l.map((e) => e.offsetHeight))]);
  assert.deepEqual(heights, [28]);
  const over = () => page.locator('#side').evaluate((e) => e.scrollHeight - e.clientHeight);
  assert.equal(await over(), 0);
  await shot('side-full');
  await page.click('.sec >> text="구독"');
  await page.waitForTimeout(400);
  assert.equal(await page.locator('.peer').first().isVisible(), false);
  assert.match(await page.innerText('.fold.shut h2'), /^구독\s*6$/);
  await shot('side-shut');
  // 다시 켜도 접힌 채로 있다
  await page.reload();
  await page.waitForSelector('.fold.shut');
  assert.equal(await page.locator('.fold.shut').count(), 1);
  await page.click('.sec >> text="구독"');
  await page.waitForTimeout(400);
  assert.equal(await page.locator('.peer').first().isVisible(), true);
}, { width: 1360, height: 860 });

test('구독: 친구가 공개하는 것을 모두 구독한다', async ({ page, open, peer, share, shot, until }) => {
  const you = await peer('이몽룡');
  await you.call({ cmd: 'create_event', event: { category_id: 'due', title: '보고 마감', start: '2027-01-07T10:00', end: '2027-01-07T11:00' } });
  await you.share({ cmd: 'open', category: 'meet', who: 'all', level: 'title' });
  await share({ cmd: 'setup', on: true, port: 48997, name: '성춘향' });
  await share({ cmd: 'request', addr: you.addr });
  const friend = async (s) => (await s({ cmd: 'state' })).friends[0];
  await share({ cmd: 'confirm', id: (await friend(share)).id });
  await you.share({ cmd: 'confirm', id: (await friend(you.share)).id });
  await until(async () => { await share({ cmd: 'sync' }); assert.equal((await friend(share)).calendars.length, 1); });
  await open();
  await page.click('[aria-label="구독 추가와 친구 관리"]');
  await page.click('.cr.all .ck');
  await page.waitForFunction(() => [...document.querySelectorAll('.pc .ck')].every((e) => e.checked));
  // 나중에 공개한 것도 고르지 않고 달력에 나온다
  await you.share({ cmd: 'open', category: 'due', who: 'all', level: 'title' });
  await until(async () => { await share({ cmd: 'sync' }); assert.equal((await friend(share)).calendars.filter((c) => c.sub).length, 2); });
  await page.waitForFunction(() => document.querySelectorAll('.pc .ck:checked').length === 3, null, { timeout: 8000 });
  await page.waitForTimeout(300);
  await shot('share-every');
  // 안내는 창 크기와 관계없이 대화창 아래쪽에 뜬다
  for (const height of [900, 1300]) {
    await page.setViewportSize({ width: 1360, height });
    assert.equal(await page.evaluate(() => Math.round(document.querySelector('dialog.wide[open]').getBoundingClientRect().bottom - document.querySelector('#snack').getBoundingClientRect().bottom)), 16);
  }
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.waitForSelector('#cal >> text=보고 마감', { state: 'attached', timeout: 8000 });
  // 하나를 끊으면 꺼진다
  await page.click('.cr:has-text("회의") .ck');
  await page.waitForFunction(() => document.querySelectorAll('.pc .ck:checked').length === 1, null, { timeout: 8000 });
}, { width: 1360, height: 900 });

test('구독: 온 요청을 화면에서 확인하면 서로 이어진다', async ({ page, open, peer, share, port, shot, until }) => {
  const you = await peer('이몽룡');
  await share({ cmd: 'setup', on: true, port: port + 1000, name: '춘향' });
  await open();
  const asked = await you.share({ cmd: 'request', addr: `127.0.0.1:${port + 1000}` });
  await page.click('.row.asks:has-text("친구 요청 1개")', { timeout: 9000 });
  await page.waitForSelector('.pc.ask:has-text("이몽룡 님의 친구 요청")');
  assert.equal(await page.innerText('.pc.ask .code'), asked.code);
  await shot('share-ask');
  await page.click('text=번호가 같습니다');
  await you.share({ cmd: 'confirm', id: asked.id });
  await page.waitForSelector('.pc:has-text("구독할 캘린더")', { timeout: 12000 });
  await until(async () => assert.equal((await you.share({ cmd: 'state' })).friends[0].state, 'on'));
}, { width: 1360, height: 900 });

test('미리보기 창의 크기를 고른다', async ({ page, open, add, call, shot, until }) => {
  await add('긴 회의', '06T10:00', '06T11:00', { location: '3층 회의실', body: JSON.stringify({ type: 'doc', content: Array.from({ length: 30 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `${i + 1}번째 안건을 논의한다` }] })) }) });
  const at = {};
  for (const [name, preview] of [['작게', 'small'], ['보통', 'normal'], ['크게', 'large']]) {
    await open();
    await page.click('[aria-label="설정"]');
    await page.click('.nav >> text=달력');
    await page.click(`[aria-label="미리보기 창"] >> text=${name}`);
    await until(async () => assert.equal((await call({ cmd: 'load', from: '2027-01-01', to: '2027-02-01' })).settings.preview, preview));
    await page.click('dialog[open] [aria-label="닫기"]');
    await page.waitForTimeout(400);
    await page.click('.tb >> text=긴 회의');
    await page.waitForSelector(`.pop.${preview} .bd`);
    await page.waitForTimeout(400);
    at[preview] = await page.locator('.pop').boundingBox();
    assert.ok(at[preview].y >= 0 && at[preview].y + at[preview].height <= 900);
    await shot(`pop-${preview}`);
  }
  assert.ok(at.small.width < at.normal.width && at.normal.width < at.large.width && at.small.height < at.normal.height && at.normal.height < at.large.height, JSON.stringify(at));
}, { width: 1360, height: 900 });

/**
 * 누를 수 있는 것끼리 겹치거나, 창 버튼에 가리거나, 글자가 잘리거나, 글자가 너무 작은 곳을 찾는다.
 * `zoom`은 화면에 실제로 그려지는 배율이다.
 */
const clashes = (page, zoom) => page.evaluate((zoom) => {
  const top = [...document.querySelectorAll('dialog[open]')].at(-1), root = top ?? document.body, out = [];
  const pop = document.querySelector('.pop');
  const seen = (e) => {
    const r = e.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || !e.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return null;
    // 스크롤이나 접힘으로 가려진 부분은 뺀다
    let [l, t, rr, b] = [Math.max(0, r.left), Math.max(0, r.top), Math.min(innerWidth, r.right), Math.min(innerHeight, r.bottom)];
    for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) {
      if (getComputedStyle(p).overflow === 'visible') continue;
      const q = p.getBoundingClientRect();
      [l, t, rr, b] = [Math.max(l, q.left), Math.max(t, q.top), Math.min(rr, q.right), Math.min(b, q.bottom)];
    }
    return rr - l > 2 && b - t > 2 ? { l, t, r: rr, b } : null;
  };
  const name = (e) => `${e.tagName.toLowerCase()}.${e.className?.baseVal ?? e.className}“${(e.getAttribute('aria-label') ?? e.textContent).trim().slice(0, 16)}”`;
  const win = document.querySelector('.win'), scope = pop && !top ? [pop] : [root];
  const hits = scope.flatMap((s) => [...s.querySelectorAll('button,input,a,textarea,[role=button]')]).filter((e) => !win?.contains(e) && !e.closest('#cal')).map((e) => [e, seen(e)]).filter(([, r]) => r);
  const cross = (a, b) => Math.min(a.r, b.r) - Math.max(a.l, b.l) > 1.5 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 1.5;
  const drawer = !top && document.querySelector('.app.os');
  for (let i = 0; i < hits.length; i++) for (let j = i + 1; j < hits.length; j++) {
    const [[a, x], [b, y]] = [hits[i], hits[j]];
    if (drawer || a.contains(b) || b.contains(a) || !cross(x, y)) continue;
    // 스크롤해도 따라오는 줄은 본문 위를 지나간다
    const stick = (e) => e.closest('.en.act,.bar2,.wh');
    if (stick(a) !== stick(b)) continue;
    const side = (e) => e.closest('#side,#tasks,.scrim');
    if (innerWidth <= 900 && side(a) !== side(b)) continue;
    out.push(`겹침 ${name(a)} / ${name(b)}`);
  }
  if (win && Math.abs(win.getBoundingClientRect().right - innerWidth) > 1) out.push('창 버튼이 오른쪽 끝에 없음');
  if (win && Math.abs(win.lastElementChild.getBoundingClientRect().right - innerWidth) > 1) out.push('닫기 버튼이 오른쪽 끝에 없음');
  const buttons = win && [...win.querySelectorAll('button')].map((e) => e.getBoundingClientRect()).map((r) => ({ l: r.left, t: r.top, r: r.right, b: r.bottom }));
  if (win) for (const [e, r] of hits) if (buttons.some((w) => cross(w, r))) out.push(`창 버튼에 가림 ${name(e)}`);
  for (const e of root.querySelectorAll('*')) {
    if (win?.contains(e) || e.closest('svg') || ![...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim()) || !seen(e)) continue;
    const s = getComputedStyle(e);
    if (parseFloat(s.fontSize) * zoom < 10.9) out.push(`작은 글자 ${(parseFloat(s.fontSize) * zoom).toFixed(1)} ${name(e)}`);
    if (e.matches('button,h1,h2,h3,label,span') && s.textOverflow !== 'ellipsis' && !e.closest('#cal') && e.scrollWidth > e.clientWidth + 2 && s.display !== 'inline') out.push(`넘침 ${name(e)}`);
  }
  if (document.documentElement.scrollWidth > innerWidth + 1) out.push('가로로 넘침');
  return [...new Set(out)];
}, zoom);

for (const [w, h] of [[1360, 860], [1000, 700], [760, 700], [480, 640]]) for (const scale of ['normal', 'small']) {
  const zoom = scale === 'small' ? 0.88 : 1;
  test(`겹침 검사: ${w}×${h}, ${scale === 'small' ? '작게' : '보통'}`, async ({ page, open, add, call, shot }) => {
    const { settings } = await call({ cmd: 'load', from: '2027-01-01', to: '2027-01-02' });
    await call({ cmd: 'set_settings', settings: { ...settings, scale } });
    for (const [t, a, b] of [['제품 기획 정기 회의', '06T10:00', '06T11:00'], ['짧은 점검', '06T13:00', '06T13:30'], ['겹친 회의', '06T10:30', '06T12:00']]) await add(t, a, b, { location: '본관 3층 대회의실', body: JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '안건을 정리한다. '.repeat(30) }] }] }) });
    await add('제주 워크숍', '05T00:00', '08T00:00', { all_day: true });
    await call({ cmd: 'add_task', task: { ...{ category_id: 'todo', minutes: 30 }, title: '보고서 초안 보내기', due: '2027-01-06' } });
    await page.addInitScript(() => localStorage.setItem('unibody', 'true'));
    await open();
    const bad = [];
    const look = async (where) => { await page.waitForTimeout(450); for (const c of await clashes(page, zoom)) bad.push(`${where}: ${c}`); await shot(`fit-${w}-${scale}-${where}`); };
    for (const [key, where] of [['w', '주'], ['m', '월'], ['d', '일'], ['l', '목록']]) { await page.keyboard.press(key); await look(where); }
    await page.keyboard.press('w'); await page.waitForTimeout(400);
    await page.keyboard.press('k'); await look('할 일'); await page.keyboard.press('k'); await page.waitForTimeout(400);
    await page.keyboard.press('b'); await look('사이드바'); await page.keyboard.press(w * (1 / zoom) > 900 ? 'b' : 'Escape'); await page.waitForTimeout(400);
    await page.locator('#cal .tb', { hasText: '짧은 점검' }).click(); await look('미리보기'); await page.keyboard.press('Escape'); await page.waitForTimeout(300);
    await page.click('[aria-label="설정"]');
    for (const t of ['디자인', '달력', '공휴일', '알림', '구독', '카테고리', '템플릿', '백업']) { await page.click(`.nav >> text=${t}`); await look(`설정 ${t}`); }
    await page.keyboard.press('Escape'); await page.waitForTimeout(400);
    await page.keyboard.press('n'); await look('새 일정'); await page.keyboard.press('Escape'); await page.waitForTimeout(400);
    await page.keyboard.press('Control+k'); await look('검색'); await page.keyboard.press('Escape'); await page.waitForTimeout(400);
    await page.locator('#cal .tb', { hasText: '짧은 점검' }).click(); await page.click('.pop >> text=기록'); await page.waitForSelector('.note .ed'); await look('기록');
    assert.deepEqual(bad, []);
  }, { width: Math.round(w / zoom), height: Math.round(h / zoom), zoom });
}

test('쓰던 새 일정을 이어 쓰고, 빈 곳을 누르면 닫기만 한다', async ({ page, open, spot, same, add, shot }) => {
  await add('기존', '06T10:00', '06T11:00');
  await open();
  const at = async (d, h) => { const p = await spot(d, h); await page.mouse.click(p.x, p.y); await page.waitForTimeout(250); };
  await at('2027-01-09', 13);
  await page.keyboard.type('중요한 회의');
  await at('2027-01-04', 15);
  assert.equal(await page.locator('.pop:not([hidden])').count(), 0);
  await shot('draft');
  await page.click('#snack >> text=이어 쓰기');
  await page.waitForSelector('.pop:not([hidden]) .big');
  assert.equal(await page.inputValue('.pop .big'), '중요한 회의');
  await page.keyboard.press('Escape');
  await page.click('#snack >> text=이어 쓰기');
  await page.waitForTimeout(250);
  await page.keyboard.press('Enter');
  await same(['01-06T10:00~01-06T11:00 기존', '01-09T13:00~01-09T14:00 중요한 회의']);
  // 아무것도 쓰지 않았으면 말없이 닫는다
  await page.waitForTimeout(6500);
  await at('2027-01-05', 13);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  assert.equal(await page.locator('#snack:not([hidden])').count(), 0);
  // 미리보기를 닫는 누르기는 새 일정을 만들지 않는다
  await page.click('.tb >> text=기존');
  await page.waitForTimeout(250);
  await at('2027-01-04', 15);
  assert.equal(await page.locator('.pop:not([hidden])').count(), 0);
  await at('2027-01-04', 15);
  assert.equal(await page.locator('.pop:not([hidden]) .big').count(), 1);
});

test('종일 칸과 시간표를 오가고, 여러 날을 끌어 만든다', async ({ page, open, spot, drag, center, same, add, shot }) => {
  await add('회의', '06T10:00', '06T11:00');
  await add('이틀', '04T00:00', '06T00:00', { all_day: true });
  await open();
  const ad = (d) => center(`[data-ad="${d}"]`);
  await drag(await center('.tb >> text=회의'), await ad('2027-01-07'));
  await same(['01-04T00:00~01-06T00:00 이틀', '01-07T00:00~01-08T00:00 회의']);
  await drag(await center('.chip:has-text("회의")'), await spot('2027-01-08', 14));
  await same(['01-04T00:00~01-06T00:00 이틀', '01-08T14:00~01-08T15:00 회의']);
  // 여러 날은 날짜만 옮긴다
  await drag(await center('.chip:has-text("이틀")'), await spot('2027-01-08', 14));
  await page.waitForTimeout(400);
  assert.ok(await page.locator('.chip:has-text("이틀")').count());
  await page.keyboard.press('Control+z');
  await same(['01-04T00:00~01-06T00:00 이틀', '01-08T14:00~01-08T15:00 회의']);
  await drag(await ad('2027-01-10'), await ad('2027-01-08'), () => shot('span-week'));
  await page.waitForSelector('.pop:not([hidden]) [aria-label="마지막 날짜"]');
  await page.keyboard.type('출장');
  await shot('span-pop');
  await page.keyboard.press('Enter');
  await same(['01-04T00:00~01-06T00:00 이틀', '01-08T00:00~01-11T00:00 출장', '01-08T14:00~01-08T15:00 회의']);
  await page.waitForTimeout(400);
  await page.keyboard.press('m');
  await page.waitForTimeout(600);
  await drag(await center('[data-cell="2027-01-19"]'), await center('[data-cell="2027-01-26"]'), () => shot('span-month'));
  await page.waitForTimeout(300);
  await page.keyboard.type('휴가');
  await page.keyboard.press('Enter');
  await same(['01-19T00:00~01-27T00:00 휴가'], '2027-01-19', '2027-02-01');
});

test('메뉴, 복제, 자판으로 옮기고 지우고 다시 하기', async ({ page, open, add, same, events, shot, until }) => {
  await add('가', '06T09:00', '06T10:00');
  await add('나', '06T14:00', '06T15:00');
  await add('다', '08T10:00', '08T11:00');
  await open();
  const now = () => page.evaluate(() => document.activeElement.querySelector('b')?.textContent);
  await page.keyboard.press('ArrowDown');
  assert.equal(await now(), '나');
  await page.keyboard.press('ArrowUp');
  assert.equal(await now(), '가');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  assert.equal(await now(), '다');
  await page.keyboard.press('Delete');
  await same(['01-06T09:00~01-06T10:00 가', '01-06T14:00~01-06T15:00 나']);
  await page.keyboard.press('Control+z');
  await until(async () => assert.equal((await events()).length, 3));
  await page.keyboard.press('Control+y');
  await same(['01-06T09:00~01-06T10:00 가', '01-06T14:00~01-06T15:00 나']);
  await page.waitForTimeout(400);
  await page.click('.tb >> text=나', { button: 'right' });
  await page.waitForSelector('.mnu');
  await shot('menu');
  await page.click('.mnu [aria-label="마감"]');
  await page.waitForTimeout(400);
  await page.click('.tb >> text=나', { button: 'right' });
  assert.equal(await page.getAttribute('.mnu [aria-label="마감"]', 'aria-checked'), 'true');
  // 복제는 날짜부터 고른다
  await page.click('.mnu >> text=복제');
  await page.waitForTimeout(300);
  await shot('copy');
  await page.keyboard.press('Control+a');
  await page.keyboard.type('1/7');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(100);
  if (await page.locator('.pop:not([hidden])').count()) await page.click('.pop >> text=저장');
  await same(['01-06T09:00~01-06T10:00 가', '01-06T14:00~01-06T15:00 나', '01-07T14:00~01-07T15:00 나']);
  await page.waitForTimeout(300);
  await page.locator('.tb >> text=가').first().click({ button: 'right' });
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.mnu').count(), 0);
  await page.click('[data-col="2027-01-05"]', { button: 'right', position: { x: 40, y: 56 * 13 + 5 } });
  await page.click('.mnu >> text=새 일정');
  await page.keyboard.type('빈 곳에서');
  await page.keyboard.press('Enter');
  await until(async () => assert.ok((await events())[0] === '01-05T13:00~01-05T14:00 빈 곳에서'));
});

test('반복을 직접 정하고, 주차와 첫 안내를 보인다', async ({ page, open, call, shot, until }) => {
  await open();
  assert.equal(await page.innerText('#title'), '2027년 1월 1주차');
  await shot('welcome');
  await page.click('[aria-label="2027년 3주차 보기"]');
  await page.waitForTimeout(500);
  assert.equal(await page.innerText('#title'), '2027년 1월 3주차');
  await page.keyboard.press('t');
  await page.waitForTimeout(500);
  await page.click('.wel >> text=첫 일정 만들기');
  await page.keyboard.type('스탠드업');
  await page.click('.pop >> text=자세히');
  await page.waitForTimeout(500);
  // 넓은 창에서는 반복, 카테고리, 알림이 두 줄 안에 들어간다
  await shot('edit');
  const lines = await page.locator('.sheet .f').evaluate((e) => e.getBoundingClientRect().height);
  assert.ok(lines < 100, `${lines}px`);
  await choose(page, '#ed-rule', '직접 정하기');
  await page.click('[aria-label="화요일"]');
  await page.click('[aria-label="목요일"]');
  await page.click('[aria-label="수요일"]');
  await page.fill('[aria-label="반복 간격"]', '2');
  await page.waitForSelector('text=첫 일정은 1월 7일 (목)입니다');
  await shot('repeat');
  await page.click('.sheet >> text=저장');
  const starts = async () => (await call({ cmd: 'load', from: '2027-01-01', to: '2027-02-10' })).events.map((e) => e.start.slice(5, 10)).join(' ');
  await until(async () => assert.equal(await starts(), '01-07 01-19 01-21 02-02 02-04'));
  await page.waitForSelector('.wel', { state: 'detached' });
  // 다시 열면 고른 대로 보인다
  await page.waitForTimeout(400);
  await page.click('.tb >> text=스탠드업');
  await page.waitForSelector('.pop:has-text("2주마다 화·목요일")');
  await page.click('.pop >> text=편집');
  await page.waitForTimeout(500);
  assert.equal(await page.getAttribute('[aria-label="목요일"]', 'aria-pressed'), 'true');
  await choose(page, '[aria-label^="반복 단위"]', '개월');
  await page.fill('[aria-label="반복 간격"]', '1');
  await choose(page, '[aria-label^="반복할 날"]', '말일');
  await page.waitForSelector('text=첫 일정은 1월 31일 (일)입니다');
  await shot('repeat-month');
  await page.keyboard.press('Escape');
});

test('할 일 메뉴와 삭제, 빈 목록, 쓰던 할 일', async ({ page, open, call, shot, until }) => {
  await call({ cmd: 'add_task', task: { id: '', category_id: 'todo', title: '견적서', body: '', due: null, start: null, minutes: 30, done_at: null, remind: null } });
  const s = (await call({ cmd: 'load', from: '2027-01-01', to: '2027-01-02' })).settings;
  await call({ cmd: 'set_settings', settings: { ...s, theme: 'dark', scale: 'small' } });
  await open();
  await page.keyboard.press('k');
  await page.waitForTimeout(500);
  await page.click('[data-task]', { button: 'right' });
  await shot('menu-task');
  await page.click('.mnu >> text=편집');
  await page.waitForTimeout(300);
  await page.fill('.pop .big', '견적서 2차');
  await page.keyboard.press('Escape');
  await page.click('#snack >> text=이어 쓰기');
  await page.waitForTimeout(300);
  assert.equal(await page.inputValue('.pop .big'), '견적서 2차');
  await page.click('.pop >> text=저장');
  const titles = async () => (await call({ cmd: 'load', from: '2027-01-01', to: '2027-01-02' })).tasks.map((t) => t.title).join();
  await until(async () => assert.equal(await titles(), '견적서 2차'));
  await page.waitForTimeout(400);
  await page.locator('[data-task] button').first().focus();
  await page.keyboard.press('Delete');
  await until(async () => assert.equal(await titles(), ''));
  await page.keyboard.press('l');
  await page.waitForTimeout(500);
  await shot('list-empty');
  await page.click('.li >> text=한 줄로 입력');
  await page.waitForTimeout(300);
  await page.keyboard.type('매월 마지막 금요일 3시 정산');
  await page.waitForSelector('text=매월 마지막 금요일');
  await shot('quick-rule');
  assert.equal(await page.locator('.find #snack:not([hidden])').evaluateAll((l) => l.filter((e) => getComputedStyle(e).position !== 'static').length), 0);
});

test('작은 입력창: 달력 없이 일정과 할 일을 추가한다', async ({ page, call, shot, until }) => {
  const load = () => call({ cmd: 'load', from: '2027-01-01', to: '2027-02-01' });
  const open = async (kind) => { await page.goto(`http://localhost:1420/?quick=${kind}`); await page.waitForSelector('.qa'); await page.addStyleTag({ content: 'body{background:linear-gradient(120deg,#9db7e8,#e8c9b0)!important}' }); };
  await open('event');
  assert.equal(await page.locator('.app').count(), 0);
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), '일정 추가');
  assert.equal(await page.isDisabled('.qf .k'), true);
  await shot('qa-empty');
  // 시각을 적지 않으면 가까운 시각을 보여 주고 그대로 넣는다
  await page.keyboard.type('자리 정리');
  assert.match(await page.innerText('.qf [role=status]'), /^오늘, .*10:\d0~11:\d0$/);
  await page.fill('.qi input', '내일 오후 3시 팀 회의 #회의 @3층');
  assert.equal(await page.innerText('.chips [aria-pressed=true]'), '회의');
  assert.match(await page.innerText('.qf [role=status]'), /^내일, 1월 7일.*15:00~16:00, 3층$/);
  await shot('qa-event');
  await page.click('.chips >> text=마감');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.qd');
  await page.waitForTimeout(350);
  await shot('qa-done');
  await until(async () => { const e = (await load()).events; assert.deepEqual(e.map((x) => [x.title, x.start, x.category_id, x.location]), [['팀 회의', '2027-01-07T15:00', 'due', '3층']]); });
  await page.waitForSelector('.qi', { timeout: 3000 });
  assert.equal(await page.inputValue('.qi input'), '');
  // 종일: 적은 내용을 따르고, 직접 바꿀 수도 있다
  const whole = page.locator('.qf .ck'), when = () => page.innerText('.qf [role=status]');
  await page.fill('.qi input', '내일 워크숍');
  assert.equal(await whole.isChecked(), true);
  await whole.click();
  assert.match(await when(), /^내일, 1월 7일.*\d\d:\d0~\d\d:\d0$/);
  await page.fill('.qi input', '내일 3시 워크숍');
  assert.equal(await whole.isChecked(), false);
  await whole.click();
  assert.match(await when(), /^내일, 1월 7일.* 종일$/);
  await shot('qa-whole');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.qd');
  await until(async () => { const e = (await load()).events.find((x) => x.title === '워크숍'); assert.deepEqual([e.all_day, e.start, e.end], [true, '2027-01-07T00:00', '2027-01-08T00:00']); });
  await page.waitForSelector('.qi', { timeout: 3000 });
  // 할 일로 바꾸어 넣는다
  await page.keyboard.press('ArrowDown');
  await page.keyboard.type('금요일까지 보고서 제출');
  assert.equal(await page.innerText('.chips [aria-pressed=true]'), '할 일');
  await page.keyboard.press('Enter');
  await until(async () => assert.deepEqual((await load()).tasks.map((t) => [t.title, t.due, t.category_id]), [['보고서 제출', '2027-01-08', 'todo']]));
  await call({ cmd: 'set_settings', settings: { ...(await load()).settings, theme: 'dark' } });
  await open('task');
  await page.keyboard.type('비품 신청');
  assert.equal(await page.innerText('.qf [role=status]'), '날짜 없음');
  await shot('qa-dark');
  await page.keyboard.press('Escape');
  assert.equal(await page.inputValue('.qi input'), '');
}, { width: 600, height: 170 });

test('좁은 창의 새 화면들', async ({ page, open, add, shot }) => {
  await add('회의', '06T10:00', '06T11:00');
  await open();
  await page.keyboard.press('w');
  await page.waitForTimeout(500);
  await shot('narrow-week');
  await page.locator('.tb').first().click({ button: 'right' });
  await page.waitForTimeout(300);
  await shot('narrow-menu');
  await page.click('.mnu >> text=편집');
  await page.waitForTimeout(500);
  await shot('narrow-edit');
  await choose(page, '#ed-rule', '직접 정하기');
  await page.waitForTimeout(300);
  await shot('narrow-repeat');
  const over = await page.evaluate(() => { const s = document.querySelector('.sheet .scr') ?? document.querySelector('.sheet'); return s.scrollWidth - s.clientWidth; });
  assert.ok(over <= 0, `가로로 ${over}px 넘침`);
}, { width: 400, height: 760 });

test('새 일정 버튼은 어느 화면에서나 오른쪽 아래에 있다', async ({ page, open, add, shot }) => {
  for (let i = 0; i < 3; i++) await add(`마감 ${i}`, '31T10:00', '31T11:00');
  await open();
  assert.equal(await page.locator('#side >> text=새 일정').count(), 0);
  for (const [w, h] of [[1360, 900], [1000, 700], [400, 760]]) {
    await page.setViewportSize({ width: w, height: h });
    for (const v of ['월', '주', '일', '목록']) {
      await page.click(`.seg[aria-label="보기"] >> text="${v}"`);
      await page.waitForTimeout(500);
      // 화면 전환 중에는 누를 수 없다
      await page.waitForFunction(() => { const r = document.querySelector('.fab').getBoundingClientRect(); return document.elementFromPoint(r.x + 27, r.y + 27)?.closest('.fab'); }, null, { timeout: 5000 });
      const b = await page.evaluate(() => { const r = document.querySelector('.fab').getBoundingClientRect(); return { r: innerWidth - r.right, b: innerHeight - r.bottom, top: !!document.elementFromPoint(r.x + 27, r.y + 27).closest('.fab') }; });
      assert.ok(b.top && b.r >= 8 && b.r <= 60 && b.b >= 4 && b.b <= 40, `${w} ${v} ${JSON.stringify(b)}`);
      if (v === '월') {
        await shot(`fab-${w}`);
        if (w > 640) assert.ok(await page.evaluate(() => { const f = document.querySelector('.fab').getBoundingClientRect(); return [...document.querySelectorAll('#cal .mo .ev')].every((e) => e.getBoundingClientRect().bottom <= f.top + 4); }), '마지막 칸의 일정을 가림');
      }
    }
  }
  // 할 일을 펴면 그 왼쪽으로 비켜선다
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.click('.seg[aria-label="보기"] >> text="주"');
  await page.click('.top [aria-label="할 일"]');
  await page.waitForTimeout(500);
  assert.ok(await page.evaluate(() => document.querySelector('.fab').getBoundingClientRect().right < document.querySelector('#tasks').getBoundingClientRect().left));
  await shot('fab-tasks');
}, { width: 1360, height: 900 });

test('사이드바를 접고 편다', async ({ page, open, shot }) => {
  await open();
  const cal = () => page.locator('#cal').boundingBox();
  const a = await cal();
  await page.click('[aria-label="사이드바 접기"]');
  await page.waitForTimeout(500);
  const b = await cal();
  assert.ok(b.width > a.width + 200 && !(await page.isVisible('#side .mini')), JSON.stringify([a, b]));
  await shot('fold');
  await page.click('.fab');
  await page.waitForSelector('dialog[open], .pop');
  await page.keyboard.press('Escape');
  await open();
  assert.ok(!(await page.isVisible('#side .mini')), '다시 켜도 접혀 있다');
  await page.keyboard.press('KeyB');
  await page.waitForTimeout(500);
  assert.equal((await cal()).width, a.width);
}, { width: 1360, height: 900 });

test('본문: 글꼴, 색, 정렬, 링크, 마크다운 원문', async ({ page, open, add, call, shot, until }) => {
  const id = await add('팀 회의', '06T10:00', '06T11:00');
  const body = async () => (await call({ cmd: 'load', from: '2027-01-06', to: '2027-01-07' })).events[0].body;
  await open();
  await page.dblclick('.tb >> text=팀 회의');
  await page.waitForSelector('.note .ed');
  await page.keyboard.type('회의 요약');
  await page.keyboard.press('Shift+Home');
  const pick = async (menu, name) => { await page.click(`.bar2 [aria-label="${menu}"]`); await page.click(`.pk :text-is("${name}")`); };
  await pick('글꼴', '고운바탕');
  await pick('글자 크기', '24');
  await page.click('.bar2 [aria-label="글자색"]');
  await page.click('.pk [aria-label="빨강"]');
  await page.click('.bar2 [aria-label="형광펜"]');
  await page.click('.pk [aria-label="노랑"]');
  await pick('정렬', '가운데');
  await page.click('.bar2 [aria-label^="밑줄"]');
  await until(async () => { for (const t of ['"f":"batang"', '"s":"24"', '"c":"red"', '"b":"yellow"', '"align":"center"', 'underline']) assert.ok((await body()).includes(t), t); });
  assert.equal(await page.evaluate(async () => { const s = getComputedStyle(document.querySelector('.ed [data-f]')); return `${s.fontSize} ${s.fontFamily.split(',')[0]} ${(await document.fonts.load('24px "Gowun Batang"', '회')).length > 0}`; }), '24px "Gowun Batang" true');
  await page.click('.bar2 [aria-label="글꼴"]');
  await page.waitForTimeout(500);
  await shot('font-menu');
  // 판이 열려 있을 때 Esc는 판만 닫는다
  await page.keyboard.press('Escape');
  await page.waitForSelector('.pk', { state: 'detached' });
  assert.ok(await page.isVisible('.note .ed'));
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.click('.bar2 [aria-label="서식 지우기"]');
  await page.click('.bar2 [aria-label="링크"]');
  await page.keyboard.type('intra.example/doc');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.ed a[href="https://intra.example/doc"]');
  // 원문으로 바꿔 고치고 돌아온다
  await page.click('.bar2 [aria-label="마크다운 원문으로 고치기"]');
  const raw = page.locator('[aria-label="마크다운 원문"]');
  assert.match(await raw.inputValue(), /data-f="batang"/);
  await shot('raw');
  await raw.fill('## 결정\n\n- [x] 일정 **확정**\n\n<span data-c="blue">파란 글</span>');
  await page.click('.bar2 [aria-label="마크다운 원문으로 고치기"]');
  await page.waitForSelector('.ed h2:text-is("결정")');
  await page.waitForSelector('.ed [data-c=blue]:text-is("파란 글")');
  await until(async () => assert.ok((await body()).includes('확정')));
  await page.click('.note [data-close]');
});

test('본문: PlantUML', async ({ page, open, add, call, shot, until }) => {
  await add('설계', '06T10:00', '06T12:00');
  await open();
  await page.dblclick('.tb >> text=설계');
  await page.waitForSelector('.note .ed');
  await page.keyboard.type('구조');
  await page.keyboard.press('Enter');
  await page.click('.bar2 [aria-label^="다이어그램"]');
  // 쓰는 동안에는 글과 그림이 함께 보인다
  await page.waitForFunction(() => document.querySelector('.uml:not(.raw) img')?.naturalWidth > 50, null, { timeout: 20000 });
  await page.waitForSelector('.uml.cur pre');
  await shot('uml-edit');
  // 밖을 누르면 그림만 남고, 그림을 누르면 다시 고칠 수 있다
  await page.click('.ed p >> text=구조');
  await page.waitForSelector('.uml:not(.cur)');
  assert.equal(await page.evaluate(() => document.querySelector('.uml pre').offsetHeight), 0);
  await shot('uml-view');
  await page.click('.uml figure');
  await page.waitForSelector('.uml.cur');
  // 복사한 PlantUML 글을 붙여넣으면 그림이 된다. Graphviz로 배치하는 그림도 된다
  await page.click('.ed p >> text=구조');
  await page.evaluate(() => {
    const d = new DataTransfer();
    d.setData('text/plain', '@startuml\n!theme cerulean\nclass 일정 {\n +제목\n}\nclass 기록\n일정 *-- 기록\n@enduml');
    document.querySelector('.ed').dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }));
  });
  await page.waitForFunction(() => { const l = [...document.querySelectorAll('.uml img')]; return l.length === 2 && l.every((i) => i.naturalWidth > 50); }, null, { timeout: 20000 });
  await page.waitForTimeout(800);
  await shot('uml-two');
  await page.click('.note [data-close]');
  await until(async () => assert.ok((await call({ cmd: 'load', from: '2027-01-06', to: '2027-01-07' })).events[0].body.includes('plantuml')));
  await page.waitForTimeout(400);
  // 읽기 화면과 보고서에서도 그림으로 보인다
  await page.click('.tb >> text=설계');
  await page.waitForFunction(() => document.querySelector('.pop .uml img')?.naturalWidth > 50);
  assert.equal(await page.evaluate(() => document.querySelector('.pop .uml pre').offsetHeight), 0);
  await page.waitForTimeout(400);
  await shot('uml-pop');
  await page.keyboard.press('Escape');
  await page.keyboard.press('r');
  await page.click('.rp >> text=기록 전체');
  await page.waitForFunction(() => document.querySelectorAll('.pap .uml:not(.raw) img').length === 2);
  await shot('uml-report');
});

for (const [name, view] of [['보통 창', { width: 1360, height: 860 }], ['작은 창', { width: 420, height: 760 }]]) {
  test(`본문과 단축키 안내: ${name}, 어두운 화면`, async ({ page, open, add, call, shot }) => {
    const doc = { type: 'doc', content: [
      { type: 'paragraph', content: ['red', 'orange', 'green', 'blue', 'purple', 'pink', 'gray'].map((c) => ({ type: 'text', text: `${c} 글자 `, marks: [{ type: 'look', attrs: { c } }] })) },
      { type: 'paragraph', content: ['yellow', 'green', 'blue', 'pink', 'gray'].map((b) => ({ type: 'text', text: `${b} 형광펜 `, marks: [{ type: 'look', attrs: { b } }] })) },
      // 정해진 값이 아니면 화면에 쓰지 않는다
      { type: 'paragraph', content: [{ type: 'text', text: '이상한 값', marks: [{ type: 'look', attrs: { f: 'x;position:fixed', s: '9999', c: 'constructor' } }] }] },
      { type: 'codeBlock', attrs: { language: 'plantuml' }, content: [{ type: 'text', text: '@startuml\nA -> B : 요청\n@enduml' }] },
      { type: 'codeBlock', attrs: { language: null }, content: [{ type: 'text', text: 'npm run build' }] },
    ] };
    await add('서식', '06T10:00', '06T12:00', { body: JSON.stringify(doc) });
    const s = (await call({ cmd: 'load', from: '2027-01-06', to: '2027-01-07' })).settings;
    await call({ cmd: 'set_settings', settings: { ...s, theme: 'dark', font: 'noto' } });
    await open();
    await page.keyboard.press('d');
    await page.keyboard.press('Shift+Slash');
    await page.waitForSelector('.help[open] >> text=체크리스트');
    await page.waitForTimeout(400);
    await shot(`help-${name}`);
    await page.keyboard.press('Escape');
    await page.click('.tb >> text=서식');
    await page.click('.pop >> text=기록');
    await page.waitForFunction(() => document.querySelector('.ed .uml img')?.naturalWidth > 50, null, { timeout: 20000 });
    assert.match(await page.evaluate(() => getComputedStyle(document.querySelector('.ed')).fontFamily), /Noto Sans KR Variable/);
    const odd = page.locator('.ed >> text=이상한 값');
    assert.deepEqual(await odd.evaluate((e) => { const c = getComputedStyle(e); return [c.position, c.fontSize]; }), ['static', await page.evaluate(() => getComputedStyle(document.querySelector('.ed')).fontSize)]);
    await page.click('.bar2 [aria-label="글자색"]');
    await page.waitForTimeout(400);
    await shot(`look-${name}`);
    assert.ok(await page.evaluate(() => { const d = document.querySelector('.note'); return d.scrollWidth <= d.clientWidth + 1; }));
  }, view);
}

test('공휴일: 표시, 추가, 숨기기, 받지 못할 때', async ({ page, open, call, shot, until, add }) => {
  const day = async (d) => (await call({ cmd: 'load', from: '2027-01-01', to: '2027-01-02' })).holidays.mine[d];
  await add('설 준비', '06T10:00', '06T11:00');
  await open();
  await page.keyboard.press('m');
  await page.waitForSelector('[data-cell="2027-01-01"] em:text-is("신정")');
  await page.keyboard.press('ArrowRight');
  await page.waitForSelector('[data-cell="2027-02-09"] em:text-is("대체공휴일(설날)")');
  await page.waitForTimeout(500);
  await shot('hol-month');
  await page.keyboard.press('w');
  await page.waitForTimeout(500);
  await shot('hol-week');
  await page.keyboard.press('t');
  await page.click('[aria-label="설정"]');
  await page.click('.nav >> text=공휴일');
  // 창립기념일을 더하고 신정을 숨긴다
  await page.fill('[aria-label="공휴일 날짜"]', '1/7');
  await page.keyboard.press('Enter');
  await page.fill('[aria-label="공휴일 이름"]', '창립기념일');
  await page.keyboard.press('Enter');
  await until(async () => assert.equal(await day('2027-01-07'), '창립기념일'));
  await page.hover('.hl >> text=신정');
  await page.click('[aria-label="신정 숨기기"]');
  await until(async () => assert.equal(await day('2027-01-01'), ''));
  // 인터넷이 막혀 있으면 가진 것을 쓴다고 알린다
  await page.click('text=지금 확인');
  await page.waitForSelector('text=연결되지 않아 앱에 든 공휴일을 씁니다', { timeout: 15000 });
  await shot('hol-set');
  // 엑셀에서 저장한(CP949) 파일
  await page.setInputFiles('[aria-label="공휴일 파일"]', { name: '휴무.csv', mimeType: 'text/csv', buffer: Buffer.from('323032372d30312d30382cc8b8bbe720c8dec0cf', 'hex') });
  await until(async () => assert.equal(await day('2027-01-08'), '회사 휴일'));
  await page.keyboard.press('Escape');
  await page.waitForSelector('.dh.hd1 em:text-is("창립기념일")');
  await page.waitForTimeout(400);
  await page.keyboard.press('Control+z');
  await until(async () => assert.equal(await day('2027-01-08'), undefined));
});

for (const [name, view] of [['중간 창', { width: 1000, height: 700 }], ['작은 창', { width: 480, height: 760 }]]) {
  test(`할 일과 빠른 입력: ${name}, 어두운 화면`, async ({ page, open, add, call, shot }) => {
    const { settings } = await call({ cmd: 'load', from: '2027-01-01', to: '2027-01-02' });
    await call({ cmd: 'set_settings', settings: { ...settings, theme: 'dark' } });
    await add('회의 일정', '06T10:00', '06T11:00');
    const task = { category_id: 'todo', minutes: 30 };
    await call({ cmd: 'add_task', task: { ...task, title: '아주 긴 제목을 가진 할 일은 줄을 바꾸어 모두 보여야 한다', due: '2027-01-05' } });
    await call({ cmd: 'add_task', task: { ...task, title: '정리', start: '2027-01-06T13:00' } });
    await open();
    await page.click('[aria-label="할 일"]');
    await page.waitForSelector('#tasks .tk');
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await shot(`tasks-${view.width}`);
    await page.click('.tk:has-text("정리") button');
    await page.waitForTimeout(300);
    // 창이 화면 밖으로 나가지 않는다
    const box = await page.locator('.pop').boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= view.width && box.y >= 0 && box.y + box.height <= view.height, JSON.stringify(box));
    await shot(`task-form-${view.width}`);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+k');
    await page.keyboard.type('내일 3시 회의');
    await page.waitForTimeout(400);
    await shot(`find-${view.width}`);
  }, view);
}

const list = tests.filter((t) => !only.length || only.some((o) => t.name.includes(o)));
await Promise.all([0, 1, 2, 3].map(async () => { while (list.length) await one(list.shift()); }));
await browser.close();
rmSync(dir, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
