// week-cos_test 시험 사이트 · 서버(Firebase Realtime Database)와 주고받는 코드는 전부 이 파일에 있다.
// 화면(index.html)은 여기 있는 함수만 부르고, onRoom 으로 받은 값(서버가 받아 준 값)만 그린다.
// 오류는 { code, where } 를 가진 Error 로 던지고, 글은 화면이 i18n.js 로 한국어/영어로 바꿔 보여 준다.

// 8주차와 같은 반 공용 Firebase 프로젝트를 쓴다. 설정값은 공개해도 되는 이름표다(사용자가 확인함).
const firebaseConfig = {
  apiKey: "AIzaSyBHAxOD0IbfXH7YK6uY4gI8bxf7dS3gszE",
  authDomain: "quest08-realtime-test.firebaseapp.com",
  databaseURL: "https://quest08-realtime-test-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "quest08-realtime-test",
  storageBucket: "quest08-realtime-test.firebasestorage.app",
  messagingSenderId: "318241573036",
  appId: "1:318241573036:web:ef37549ffaf0fe5adb7709"
};

// 8주차 채팅방(apps/younkijung)과 섞이지 않게 시험은 apps/younkijung-cos/rooms/{시험 코드} 에 둔다.
// 선생님이 게시한 보안 규칙(database.rules.json) 안에서 동작한다. 규칙은 고치지 않는다.
export const APP_ID = 'younkijung-cos';
const ROOMS = `apps/${APP_ID}/rooms`;

const FIREBASE_VERSION = '13.4.0';
const sdkUrl = (name) => `https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-${name}.js`;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

let F = null, db = null, auth = null, uid = null;
let connected = false;
let offset = 0;        // 서버 시각 - 내 시계
let room = null;
let hooks = {};

// ---------- 시작: Firebase 불러오기 + 익명 로그인(저절로) ----------
// role: 'admin'(감독관 주소 ?admin) 또는 'student'. 둘은 Firebase 앱 이름이 달라서 같은 브라우저에서도 다른 사람(uid)이다.
export async function start(h, role) {
  hooks = h || {};
  try {
    const [appMod, authMod, dbMod] = await Promise.all([import(sdkUrl('app')), import(sdkUrl('auth')), import(sdkUrl('database'))]);
    F = { ...appMod, ...authMod, ...dbMod };
    const app = F.initializeApp(firebaseConfig, role === 'admin' ? 'cos-admin' : 'cos-student');
    auth = F.getAuth(app);
    db = F.getDatabase(app);
  } catch (e) {
    report(fail(e.code ? e : 'app/sdk-load-failed', 'init'));
    return;
  }
  F.onAuthStateChanged(auth, async (user) => {
    if (user) { uid = user.uid; hooks.onSignedIn && hooks.onSignedIn(uid); return; }
    uid = null;
    try { await F.signInAnonymously(auth); } catch (e) { report(fail(e, 'login')); }
  }, (e) => report(fail(e, 'login')));
  F.onValue(F.ref(db, '.info/connected'), (s) => {
    connected = s.val() === true;
    hooks.onConnection && hooks.onConnection(connected);
    if (connected && room) registerPresence(room);
  });
  F.onValue(F.ref(db, '.info/serverTimeOffset'), (s) => { offset = Number(s.val()) || 0; emit(); });
  window.addEventListener('pagehide', () => { try { F.goOffline(db); } catch (e) {} });
  window.addEventListener('pageshow', (ev) => { if (ev.persisted) { try { F.goOnline(db); } catch (e) {} } });
}

export function serverNow() { return Date.now() + offset; }
export function myUid() { return uid; }

// ---------- 감독관: 시험 만들기 ----------
// mode: 'short'(25분 · 5문제) 또는 'full'(50분 · 10문제). 학생이 입장할 때 이 방식대로 문제를 뽑는다.
export async function createExam(adminName, mode) {
  need();
  const name = checkName(adminName, 'create');
  mode = mode === 'full' ? 'full' : 'short';
  for (let i = 0; i < 8; i++) {
    const code = randomCode();
    const ownerRef = F.ref(db, `${ROOMS}/${code}/owner`);
    try {
      if ((await F.get(ownerRef)).exists()) continue;
      await F.set(ownerRef, uid);
      await F.set(F.ref(db, `${ROOMS}/${code}/members/${uid}`), { name, role: 'admin' });
      await F.set(F.ref(db, `${ROOMS}/${code}/state`), { status: 'waiting', mode, createdAt: F.serverTimestamp() });
      enter(code, uid);
      return code;
    } catch (e) {
      if (isPermission(e)) {
        const again = await F.get(ownerRef).catch(() => null);
        if (again && again.exists() && again.val() !== uid) continue;
      }
      throw fail(e, 'create');
    }
  }
  throw fail('room/no-code', 'create');
}

// ---------- 응시자: 시험 코드와 이름으로 들어가기 ----------
// level: '2' 또는 '3' (응시자가 고른 급수)
// pickIds(level, mode): 이 사람에게 낼 문제 번호를 고르는 함수(처음 들어올 때 한 번만 쓴다)
export async function joinExam(rawCode, rawName, level, pickIds) {
  need();
  const code = normalizeCode(rawCode);
  if (!/^[A-Z0-9]{4}$/.test(code)) throw fail('room/bad-code', 'join');
  const name = checkName(rawName, 'join');
  if (level !== '2' && level !== '3') throw fail('level/none', 'join');
  const base = `${ROOMS}/${code}`;
  let owner;
  let myLevel = level;
  try {
    const o = await F.get(F.ref(db, `${base}/owner`));
    if (!o.exists()) throw fail('room/not-found', 'join');
    owner = o.val();
    if (owner === uid) {
      await F.update(F.ref(db, `${base}/members/${uid}`), { name, role: 'admin' });
    } else {
      await F.update(F.ref(db, `${base}/members/${uid}`), { name, role: 'taker' });
      // 처음 들어올 때만 급수와 문제를 정한다(다시 들어와도 바뀌지 않는다)
      const mine = await F.get(F.ref(db, `${base}/members/${uid}`));
      const v = mine.val() || {};
      if (!Array.isArray(v.ids) || !v.level) {
        const st = (await F.get(F.ref(db, `${base}/state`))).val() || {};   // 이제 이 시험 사람이라 읽을 수 있다
        await F.update(F.ref(db, `${base}/members/${uid}`), { level, ids: pickIds(level, st.mode === 'full' ? 'full' : 'short'), joinedAt: F.serverTimestamp() });
      } else {
        myLevel = String(v.level);
      }
    }
  } catch (e) {
    throw fail(e, 'join');
  }
  enter(code, owner);
  return { code, name, isAdmin: owner === uid, level: myLevel };
}

// 전에 들어온 시험이면(서버에 내 자리가 있으면) 이름을 다시 묻지 않고 들어간다. 아니면 null
export async function rejoinExam(rawCode) {
  need();
  const code = normalizeCode(rawCode);
  if (!/^[A-Z0-9]{4}$/.test(code)) return null;
  const base = `${ROOMS}/${code}`;
  let me, owner;
  try {
    me = await F.get(F.ref(db, `${base}/members/${uid}`));
    if (!me.exists() || !me.val() || !me.val().name) return null;
    owner = (await F.get(F.ref(db, `${base}/owner`))).val();
  } catch (e) {
    if (isPermission(e)) return null;
    throw fail(e, 'join');
  }
  enter(code, owner);
  return { code, name: me.val().name, isAdmin: owner === uid, level: me.val().level ? String(me.val().level) : null };
}

export function leaveExam() {
  const r = room;
  if (!r) return;
  room = null;
  r.unsubs.forEach((u) => u());
  const connRef = F.ref(db, `${r.path}/online/${uid}/${r.connId}`);
  F.onDisconnect(connRef).cancel().catch(() => {});
  F.remove(connRef).catch(() => {});
  emit();
}

// ---------- 응시자: 답안 저장 · 채점 결과 · 제출 ----------
export async function saveAnswer(pid, code) {
  const r = needRoom('save');
  try { await F.set(F.ref(db, `${r.path}/members/${uid}/answers/${pid}`), String(code).slice(0, 20000)); }
  catch (e) { throw fail(e, 'save'); }
}

export async function saveResult(pid, res) {
  const r = needRoom('save');
  try { await F.set(F.ref(db, `${r.path}/members/${uid}/results/${pid}`), { ok: !!res.ok, passed: res.passed | 0, total: res.total | 0, at: F.serverTimestamp() }); }
  catch (e) { throw fail(e, 'save'); }
}

// 풀이 기록: 실행·제출·문제 이동·자동 기록 때마다 그때의 코드를 남긴다(감독관이 이름별로 본다)
// entry = { pid, kind: 'run'|'submit'|'snapshot'|'final', code, ok?, passed?, total?, error? }
export async function appendLog(entry) {
  const r = needRoom('save');
  const data = { t: F.serverTimestamp(), pid: String(entry.pid || ''), kind: String(entry.kind || ''), code: String(entry.code || '').slice(0, 20000) };
  if (entry.passed != null) { data.passed = entry.passed | 0; data.total = entry.total | 0; data.ok = !!entry.ok; }
  if (entry.error) data.error = String(entry.error).slice(0, 300);
  try { await F.push(F.ref(db, `${r.path}/members/${uid}/log`), data); }
  catch (e) { throw fail(e, 'save'); }
}

export async function finishExam(score) {
  const r = needRoom('save');
  try { await F.update(F.ref(db, `${r.path}/members/${uid}`), { score: score | 0, finishedAt: F.serverTimestamp() }); }
  catch (e) { throw fail(e, 'save'); }
}

// ---------- 감독관: 시작 · 종료 ----------
export async function startExam(durationMin) {
  const r = needRoom('state');
  try { await F.update(F.ref(db, `${r.path}/state`), { status: 'running', startAt: F.serverTimestamp(), durationMin: durationMin | 0 }); }
  catch (e) { throw fail(e, 'state'); }
}

export async function endExam() {
  const r = needRoom('state');
  try { await F.update(F.ref(db, `${r.path}/state`), { status: 'ended', endedAt: F.serverTimestamp() }); }
  catch (e) { throw fail(e, 'state'); }
}

// ---------- 방 안: 서버 값 듣기 ----------
function enter(code, owner) {
  leaveExam();
  const r = {
    code, owner,
    path: `${ROOMS}/${code}`,
    isAdmin: owner === uid,
    unsubs: [],
    state: null,
    members: {},
    online: {},
    connId: F.push(F.ref(db, '_')).key,
    connPending: true,
    loaded: { state: false, me: false },
  };
  room = r;
  const onErr = (e) => { if (room === r) report(fail(e, 'read')); };
  r.unsubs.push(F.onValue(F.ref(db, `${r.path}/state`), (s) => { r.state = s.val() || {}; r.loaded.state = true; emit(); }, onErr));
  if (r.isAdmin) {
    // 감독관은 모든 응시자의 답안과 접속 상태를 본다
    r.unsubs.push(F.onValue(F.ref(db, `${r.path}/members`), (s) => { r.members = s.val() || {}; r.loaded.me = true; emit(); }, onErr));
    r.unsubs.push(F.onValue(F.ref(db, `${r.path}/online`), (s) => { r.online = s.val() || {}; emit(); }, onErr));
  } else {
    // 응시자는 내 자리만 듣는다
    r.unsubs.push(F.onValue(F.ref(db, `${r.path}/members/${uid}`), (s) => { r.members = { [uid]: s.val() || {} }; r.loaded.me = true; emit(); }, onErr));
  }
  if (connected) registerPresence(r);
  emit();
}

async function registerPresence(r) {
  const connRef = F.ref(db, `${r.path}/online/${uid}/${r.connId}`);
  r.connPending = true;
  try {
    await F.onDisconnect(connRef).remove();
    await F.set(connRef, true);
    if (room === r) { r.connPending = false; emit(); }
  } catch (e) {
    if (room === r) report(fail(e, 'online'));
  }
}

let emitQueued = false;
function emit() {
  if (emitQueued) return;
  emitQueued = true;
  queueMicrotask(() => { emitQueued = false; hooks.onRoom && hooks.onRoom(buildView()); });
}

function buildView() {
  const r = room;
  if (!r) return null;
  const online = (id) => {
    let keys = Object.keys(r.online[id] || {});
    if (id === uid && r.connPending) keys = keys.filter((k) => k !== r.connId);
    return keys.length > 0;
  };
  const members = Object.entries(r.members)
    .filter(([id]) => id !== r.owner)
    .map(([id, m]) => ({
      uid: id,
      name: (m && typeof m.name === 'string') ? m.name : '?',
      ids: Array.isArray(m && m.ids) ? m.ids.filter((x) => typeof x === 'string').slice(0, 10) : [],
      answers: (m && m.answers && typeof m.answers === 'object') ? m.answers : {},
      results: (m && m.results && typeof m.results === 'object') ? m.results : {},
      score: m && Number.isFinite(m.score) ? m.score : null,
      level: m && (m.level === '2' || m.level === '3' || m.level === 2 || m.level === 3) ? String(m.level) : null,
      joinedAt: m && Number.isFinite(m.joinedAt) ? m.joinedAt : null,
      log: (m && m.log && typeof m.log === 'object') ? Object.entries(m.log).map(([k, x]) => ({ key: k, ...x })).filter((x) => x && Number.isFinite(x.t)).sort((a, b) => a.t - b.t || (a.key < b.key ? -1 : 1)) : [],
      finishedAt: m && Number.isFinite(m.finishedAt) ? m.finishedAt : null,
      online: online(id),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ko') || (a.uid < b.uid ? -1 : 1));
  const st = r.state || {};
  const state = {
    status: ['waiting', 'running', 'ended'].includes(st.status) ? st.status : 'waiting',
    startAt: Number.isFinite(st.startAt) ? st.startAt : null,
    mode: st.mode === 'full' ? 'full' : 'short',
    durationMin: Number.isFinite(st.durationMin) && st.durationMin > 0 ? st.durationMin : (st.mode === 'full' ? 50 : 25),
    endedAt: Number.isFinite(st.endedAt) ? st.endedAt : null,
  };
  state.endAt = state.startAt ? state.startAt + state.durationMin * 60000 : null;
  if (state.endedAt && state.endAt) state.endAt = Math.min(state.endAt, state.endedAt);
  const meRaw = r.members[uid];
  return {
    code: r.code,
    isAdmin: r.isAdmin,
    ready: r.loaded.state && r.loaded.me,
    state,
    me: r.isAdmin ? null : (members.find((m) => m.uid === uid) || (meRaw ? null : null)),
    members,
  };
}

// ---------- 도움 ----------
export function normalizeCode(raw) {
  return String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function randomCode() {
  const b = new Uint8Array(4);
  crypto.getRandomValues(b);
  return [...b].map((x) => CODE_CHARS[x % CODE_CHARS.length]).join('');
}

function checkName(raw, where) {
  const name = String(raw || '').trim();
  if (name.length < 1) throw fail('name/empty', where);
  if (name.length > 10) throw fail('name/too-long', where);
  return name;
}

function need() {
  if (!F || !db || !uid) throw fail('app/not-ready', 'init');
}

function needRoom(where) {
  need();
  if (!room) throw fail('room/not-in', where);
  return room;
}

function isPermission(e) {
  const s = `${(e && e.code) || ''} ${(e && e.message) || ''}`.toLowerCase();
  return s.includes('permission_denied') || s.includes('permission-denied') || s.includes('permission denied');
}

// 오류를 { code, where, detail } 로 맞춘다. 글은 화면이 언어에 맞게 만든다.
function fail(e, where) {
  if (e && e.isExamError) return e;
  let code = typeof e === 'string' ? e : ((e && e.code) || '');
  if (typeof e !== 'string') {
    if (isPermission(e)) code = 'PERMISSION_DENIED';
    else if (!code && /offline/i.test((e && e.message) || '')) code = 'offline';
  }
  const err = new Error(code || 'unknown');
  err.code = code || 'unknown';
  err.where = where;
  err.detail = typeof e === 'string' ? '' : String((e && e.message) || '').slice(0, 120);
  err.isExamError = true;
  return err;
}

function report(err) {
  hooks.onError && hooks.onError(err);
}
