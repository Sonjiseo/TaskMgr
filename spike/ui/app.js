const { invoke, convertFileSrc } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = (s) => document.querySelector(s);
const el = (tag, text, cls) => {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (cls) n.className = cls;
  return n;
};

// ---------- 결과와 기록 ----------
const KEY = 'check-v1';
const saved = (() => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } })();
const NAMES = { net: '서로 접속', tray: '창을 닫아도 동작', toast: '버튼이 있는 알림', image: '이미지 붙여넣기', fx: '화면 효과' };
const store = () => localStorage.setItem(KEY, JSON.stringify(saved));
const paint = (t) => { const s = $(`[data-t=${t}]`); if (saved[t]) s.dataset.s = saved[t].s; };
/** s: ok 통과, no 실패, part 일부 확인 */
const result = (t, s, note) => { saved[t] = { ...saved[t], s, note }; store(); paint(t); };
const log = (text) => {
  const li = el('li');
  li.append(el('span', new Date().toLocaleTimeString('ko-KR', { hour12: false })), el('div', text));
  $('#log').prepend(li);
  while ($('#log').children.length > 100) $('#log').lastChild.remove();
};

// ---------- 내 PC ----------
let me;
const drawMe = () => {
  const box = $('#me');
  const item = (k, v) => { const d = el('div'); d.append(el('span', k), el('b', v)); return d; };
  box.replaceChildren(
    item('내 PC 이름', me.name),
    item('동료에게 알려줄 IP', me.ips.join(', ') || '네트워크 연결 없음'),
    item('포트', String(me.port)),
  );
  if (me.server_error) box.append(el('div', `포트 ${me.port}을(를) 열지 못해 동료가 접속할 수 없습니다. (${me.server_error})`, 'bad'));
};

// ---------- 접속 ----------
const FAIL = {
  name: '주소를 찾을 수 없습니다. IP나 PC 이름을 다시 확인하세요.',
  timeout: '응답이 없습니다. 방화벽이 막고 있거나 PC가 꺼져 있습니다.',
  refused: 'PC는 켜져 있지만 앱이 응답하지 않습니다. 앱이 실행 중인지 확인하세요.',
  unreachable: '그 PC로 가는 네트워크 경로가 없습니다.',
  protocol: '연결은 됐지만 이 앱의 응답이 아닙니다. 보안 장비가 통신을 가로채거나 다른 프로그램이 포트를 쓰고 있을 수 있습니다.',
  changed: '전에 확인한 PC와 인증서가 다릅니다. 동료가 앱을 다시 설치했는지 물어보세요.',
};
// 동료가 내 PC로 접속하지 못했을 때는 내 PC 쪽 원인을 알려 준다
const BACK = {
  timeout: '동료의 접속이 내 PC에 닿지 않습니다. 내 PC나 중간의 방화벽이 막고 있습니다.',
  refused: '내 PC의 포트가 열려 있지 않습니다. 위쪽의 포트 오류를 확인하세요.',
  protocol: '동료가 접속 결과를 보내지 못했습니다. 양쪽 앱의 버전이 같은지 확인하세요.',
};
const line = (box, label, o, words = FAIL) => {
  box.append(el('b', label), o.ok ? el('span', `성공, ${o.ok.ms}ms`, 'ok') : el('span', words[o.fail] ?? FAIL[o.fail], 'no'));
};
const firewallHelp = () => {
  const d = el('div');
  d.append(el('p', '먼저 IT 담당자에게 아래 명령을 관리자 PowerShell에서 실행해 달라고 요청하세요.'),
    el('code', `New-NetFirewallRule -DisplayName "Calendar Check" -Direction Inbound -Action Allow -Protocol TCP -LocalPort ${me.port} -RemoteAddress LocalSubnet -Program "${me.exe}"`),
    el('p', '동료 PC가 다른 대역(서브넷)에 있으면 LocalSubnet 대신 그 대역을 적어야 합니다.'));
  return d;
};
$('#nf').addEventListener('submit', async (e) => {
  e.preventDefault();
  const target = $('#ip').value.trim();
  if (!target) return $('#ip').focus();
  const button = e.submitter ?? $('#nf button');
  button.disabled = true;
  $('#nr').replaceChildren(el('p', '확인하는 중입니다. 최대 20초쯤 걸립니다.'));
  try {
    const { out, back } = await invoke('connect', { target });
    const box = el('div', null, 'r');
    line(box, '내 PC → 동료', out);
    if (back) line(box, '동료 → 내 PC', back, BACK);
    $('#nr').replaceChildren(box);
    if (out.ok) $('#nr').append(el('p', `상대 PC 이름은 ${out.ok.hello.name}입니다.`));
    if (back?.fail === 'timeout') $('#nr').append(firewallHelp());
    if (out.fail === 'changed') {
      const b = el('button', '새 인증서로 다시 확인');
      b.onclick = async () => { await invoke('forget', { target }); $('#nf').requestSubmit(); };
      $('#nr').append(b);
    }
    const word = (o) => (o ? (o.ok ? `성공 ${o.ok.ms}ms` : `실패(${o.fail})`) : '확인 못 함');
    const note = `나→동료 ${word(out)}, 동료→나 ${word(back)}`;
    result('net', out.ok && back?.ok ? 'ok' : out.ok ? 'part' : 'no', note);
    log(note);
    localStorage.setItem('check-ip', target);
  } catch (err) {
    $('#nr').replaceChildren(el('p', `확인하지 못했습니다: ${err}`, 'no'));
  } finally {
    button.disabled = false;
  }
});

// ---------- 트레이 ----------
const drawTray = () => { if (saved.tray?.n) $('#tr').replaceChildren(el('p', `창이 닫힌 동안 ${saved.tray.n}번 응답했습니다.`, 'ok')); };
listen('incoming', ({ payload: p }) => {
  log(`${p.ip}에서 ${p.what === 'hello' ? '접속했습니다' : '양방향 확인을 요청했습니다'}${p.hidden ? ' (창이 닫힌 상태)' : ''}`);
  if (p.hidden && p.what === 'hello') {
    const n = (saved.tray?.n || 0) + 1;
    saved.tray = { n };
    result('tray', 'ok', `창이 닫힌 동안 ${n}번 응답`);
    drawTray();
  }
});
listen('server-error', ({ payload }) => { me.server_error = payload; drawMe(); });

// ---------- 알림 ----------
const TOAST = { snooze: '‘10초 뒤 다시’ 버튼', open: '‘열기’ 버튼', again: '10초 뒤 다시 표시', '': '알림 본문 누르기' };
const drawToast = () => {
  const done = saved.toast?.done || [];
  if (!saved.toast) return;
  $('#tl').replaceChildren(...['snooze', 'again', 'open'].map((k) => el('li', `${TOAST[k]}: ${done.includes(k) ? '확인됨' : '아직'}`, done.includes(k) ? 'ok' : '')));
};
$('#tb').onclick = async () => {
  try {
    await invoke('toast');
    log('알림을 띄웠습니다');
    if (!saved.toast?.done) { saved.toast = { done: [] }; result('toast', 'part', '알림 표시 요청함, 버튼 확인 전'); }
    drawToast();
  } catch (err) {
    saved.toast = { done: [] };
    result('toast', 'no', String(err));
    $('#tl').replaceChildren(el('li', String(err), 'no'));
  }
};
listen('toast', ({ payload: a }) => {
  if (a === 'failed') return log('다시 알림을 띄우지 못했습니다');
  log(`${TOAST[a] ?? a} 확인`);
  const done = [...new Set([...(saved.toast?.done || []), a])];
  saved.toast = { done };
  const all = ['snooze', 'again', 'open'].every((k) => done.includes(k));
  result('toast', all ? 'ok' : 'part', `확인: ${done.map((k) => TOAST[k] ?? k).join(', ')}`);
  drawToast();
});

// ---------- 이미지 ----------
const session = Date.now().toString(36);
const drawImages = async (added) => {
  const list = await invoke('list_images');
  $('#il').replaceChildren(...list.slice(0, 12).map((h) => { const i = new Image(); i.alt = '저장된 이미지'; i.src = convertFileSrc(h, 'img'); return i; }));
  if (added || !list.length) return;
  // 지난 실행에서 저장한 이미지가 실제로 그려지면 재시작 후 유지까지 확인된 것이다
  try {
    await $('#il img').decode();
    if (saved.image?.session && saved.image.session !== session && saved.image.s !== 'ok') {
      result('image', 'ok', '붙여넣기, 저장, 재시작 후 유지');
      $('#ir').replaceChildren(el('p', '다시 켠 뒤에도 이미지가 남아 있습니다.', 'ok'));
    }
  } catch { result('image', 'no', '저장한 이미지를 다시 열지 못함'); }
};
document.addEventListener('paste', async (e) => {
  if (e.target.closest?.('input')) return;
  e.preventDefault();
  const c = e.clipboardData;
  const file = [...c.files, ...[...c.items].map((i) => i.getAsFile())].find((f) => f?.type.startsWith('image/'));
  if (!file) return $('#ir').replaceChildren(el('p', '클립보드에 이미지가 없습니다. 화면을 캡처한 뒤 다시 붙여넣으세요.', 'no'));
  try {
    const t = performance.now();
    await invoke('save_image', new Uint8Array(await file.arrayBuffer()));
    const text = `${Math.round(file.size / 1024)}KB 이미지를 ${Math.round(performance.now() - t)}ms에 저장했습니다`;
    $('#ir').replaceChildren(el('p', `${text}. 앱을 종료하고 다시 켜서 남아 있는지 확인하세요.`, 'ok'));
    log(text);
    if (saved.image?.s !== 'ok') { saved.image = { session }; result('image', 'part', '붙여넣기와 저장 확인, 재시작 확인 전'); }
    drawImages(true);
  } catch (err) {
    $('#ir').replaceChildren(el('p', String(err), 'no'));
    result('image', 'no', String(err));
  }
});

// ---------- 화면 효과 ----------
$('#fb').onclick = async () => {
  $('#fb').disabled = true;
  const has = {
    '화면 전환 (View Transitions)': 'startViewTransition' in document,
    '창 열림·닫힘 효과': CSS.supports('transition-behavior', 'allow-discrete') && 'CSSStartingStyleRule' in window,
    '반투명 배경': CSS.supports('backdrop-filter', 'blur(1px)'),
    '라이트·다크 색': CSS.supports('color', 'light-dark(red, blue)'),
  };
  const box = $('#fs');
  box.replaceChildren(...Array.from({ length: 60 }, (_, i) => { const n = el('i'); n.style.left = `${(i % 20) * 5}%`; n.style.top = `${Math.floor(i / 20) * 14}px`; return n; }));
  const runs = [...box.children].map((n, i) => n.animate([{ transform: 'none' }, { transform: `translate(${60 - i * 2}px, ${(i % 5) * 3}px) scale(1.2)` }], { duration: 400, iterations: 5, direction: 'alternate', easing: 'ease-in-out' }));
  const gaps = [];
  let last = await new Promise(requestAnimationFrame);
  const end = last + 2000;
  while (last < end) { const now = await new Promise(requestAnimationFrame); gaps.push(now - last); last = now; }
  runs.forEach((r) => r.cancel());
  const total = gaps.reduce((a, b) => a + b, 0);
  const fps = Math.round(gaps.length / total * 1000);
  const slow = gaps.filter((g) => g > 34).length;
  box.replaceChildren();
  const missing = Object.entries(has).filter(([, v]) => !v).map(([k]) => k);
  $('#fl').replaceChildren(
    ...Object.entries(has).map(([k, v]) => el('li', `${k}: ${v ? '지원' : '지원 안 함, 효과 없이 바로 바뀜'}`, v ? 'ok' : 'no')),
    el('li', `초당 ${fps}장면, 끊긴 순간 ${slow}번`, fps >= 50 && slow < 5 ? 'ok' : 'no'),
  );
  result('fx', fps < 50 || slow >= 5 ? 'no' : missing.length ? 'part' : 'ok', `초당 ${fps}장면, 끊김 ${slow}번${missing.length ? `, 미지원: ${missing.join(', ')}` : ''}`);
  log(`화면 효과: ${saved.fx.note}`);
  $('#fb').disabled = false;
};

// ---------- 결과 복사 ----------
// 밖으로 보내도 되도록 PC 이름, IP, 인증서 지문은 넣지 않는다
$('#copy').onclick = async () => {
  const S = { ok: '통과', no: '실패', part: '일부 확인' };
  const text = [
    '## 캘린더 사전 점검 결과', '',
    `- 앱 ${me.version}, ${me.os}, WebView ${me.webview || '알 수 없음'}`,
    `- 포트 열기: ${me.server_error ? `실패 (${me.server_error})` : '성공'}`,
    ...Object.entries(NAMES).map(([k, n]) => `- ${n}: ${S[saved[k]?.s] || '확인 전'}${saved[k]?.note ? ` (${saved[k].note})` : ''}`),
  ].join('\n');
  try { await navigator.clipboard.writeText(text); $('#copy').textContent = '복사했습니다'; } catch { $('#copy').textContent = '복사하지 못했습니다'; }
  setTimeout(() => { $('#copy').textContent = '결과 복사'; }, 1800);
};

// ---------- 시작 ----------
(async () => {
  me = await invoke('info');
  drawMe();
  $('#ip').value = localStorage.getItem('check-ip') || '';
  Object.keys(NAMES).forEach(paint);
  drawTray();
  drawToast();
  if (saved.net?.note) $('#nr').append(el('p', `지난 결과: ${saved.net.note}`));
  if (saved.fx?.note) $('#fl').append(el('li', `지난 결과: ${saved.fx.note}`));
  drawImages();
  log('앱을 시작했습니다');
})();
