// week-08 채팅방 · 주고받는 코드는 전부 이 파일에 있다.
// 화면(index.html)은 여기 있는 start · createRoom · joinRoom · rejoinRoom · leaveRoom · sendMessage · startGame · passTurn 만 부르고,
// onRoom 으로 받은 값(서버가 받아 준 값)만 그린다.
// 끝말잇기 낱말 줄과 차례는 그 방의 state 칸에 있다. 낱말이 맞는지 계산하는 규칙은 wordchain.js 에 있다.

import { checkWord, cleanWord, nextTurn } from './wordchain.js';

// Firebase 설정값은 공개해도 되는 이름표다(비밀번호가 아니다). 데이터를 지키는 것은 익명 로그인과 선생님이 게시한 보안 규칙이다.
const firebaseConfig = {
  apiKey: "AIzaSyBHAxOD0IbfXH7YK6uY4gI8bxf7dS3gszE",
  authDomain: "quest08-realtime-test.firebaseapp.com",
  databaseURL: "https://quest08-realtime-test-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "quest08-realtime-test",
  storageBucket: "quest08-realtime-test.firebasestorage.app",
  messagingSenderId: "318241573036",
  appId: "1:318241573036:web:ef37549ffaf0fe5adb7709"
};

// 반 친구들과 함께 쓰는 데이터베이스라서 내 방은 모두 apps/younkijung/rooms 아래에 둔다.
// (저장소 원격 주소 github.com/younkiJung/QUEST-TRACK-2 의 아이디를 소문자로)
export const APP_ID = 'younkijung';
const ROOMS = `apps/${APP_ID}/rooms`;

const FIREBASE_VERSION = '13.4.0';
const sdkUrl = (name) => `https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-${name}.js`;

// 방 코드 글자: 규칙은 A-Z, 0-9 를 받지만 헷갈리는 0·O·1·I 는 만들 때 빼 둔다.
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MESSAGE_LIMIT = 100; // 화면에 보이는 최근 말 개수

let F = null;        // 불러온 Firebase 함수들
let db = null;
let auth = null;
let uid = null;
let connected = false;
let room = null;     // 지금 들어가 있는 방
let hooks = {};

// ---------- 시작: Firebase 를 불러오고 익명 로그인 ----------
// hooks: onSignedIn(uid), onConnection(connected), onRoom(view), onError(text)
export async function start(h) {
  hooks = h || {};
  try {
    const [appMod, authMod, dbMod] = await Promise.all([
      import(sdkUrl('app')), import(sdkUrl('auth')), import(sdkUrl('database')),
    ]);
    F = { ...appMod, ...authMod, ...dbMod };
  } catch (e) {
    report(codeError('app/sdk-load-failed'), 'init');
    return;
  }
  try {
    const app = F.initializeApp(firebaseConfig);
    auth = F.getAuth(app);       // 로그인은 브라우저에 남는다 → 같은 브라우저로 오면 같은 사람(같은 uid)
    db = F.getDatabase(app);
  } catch (e) {
    report(e, 'init');
    return;
  }

  F.onAuthStateChanged(auth, async (user) => {
    if (user) {
      uid = user.uid;
      hooks.onSignedIn && hooks.onSignedIn(uid);
      return;
    }
    uid = null;
    try { await F.signInAnonymously(auth); } // 로그인 단추·창 없이 저절로
    catch (e) { report(e, 'login'); }
  }, (e) => report(e, 'login'));

  F.onValue(F.ref(db, '.info/connected'), (snap) => {
    connected = snap.val() === true;
    hooks.onConnection && hooks.onConnection(connected);
    if (connected && room) registerPresence(room);
  });

  // 탭을 닫거나, 뒤로 가거나, 다른 주소로 가면 연결을 바로 끊는다 → 서버가 내 "들어와 있음" 표시를 곧바로 지운다.
  window.addEventListener('pagehide', () => { try { F.goOffline(db); } catch (e) { /* 이미 끊김 */ } });
  // 뒤로 가기로 이 페이지가 그대로 돌아오면 다시 연결한다 → .info/connected 가 true 가 되며 다시 들어온 것으로 보인다.
  window.addEventListener('pageshow', (ev) => { if (ev.persisted) { try { F.goOnline(db); } catch (e) { /* 무시 */ } } });
}

// ---------- ① 방 만들기 ----------
export async function createRoom() {
  need();
  for (let i = 0; i < 8; i++) {
    const code = randomCode();
    const ownerRef = F.ref(db, `${ROOMS}/${code}/owner`);
    try {
      const snap = await F.get(ownerRef);
      if (snap.exists()) continue;           // 이미 있는 코드면 다른 코드로
      await F.set(ownerRef, uid);            // 서버가 받아 줘야 방이 생긴다
      return code;
    } catch (e) {
      if (isPermission(e)) {
        // 그 사이에 다른 사람이 같은 코드를 가져갔을 수 있다 → 다시 확인
        const again = await F.get(ownerRef).catch(() => null);
        if (again && again.exists() && again.val() !== uid) continue;
      }
      throw wrap(e, 'create');
    }
  }
  throw wrap(codeError('room/no-code'), 'create');
}

// ---------- ② 방 코드와 별명으로 들어가기 ----------
export async function joinRoom(rawCode, rawName) {
  need();
  const code = normalizeCode(rawCode);
  if (!/^[A-Z0-9]{4}$/.test(code)) throw wrap(codeError('room/bad-code'), 'join');
  const name = String(rawName || '').trim();
  if (name.length < 1) throw wrap(codeError('name/empty'), 'join');
  if (name.length > 10) throw wrap(codeError('name/too-long'), 'join');
  try {
    const owner = await F.get(F.ref(db, `${ROOMS}/${code}/owner`));
    if (!owner.exists()) throw codeError('room/not-found');
    await F.set(F.ref(db, `${ROOMS}/${code}/members/${uid}`), { name });
  } catch (e) {
    throw wrap(e, 'join');
  }
  enterRoom(code, name);
  return { code, name };
}

// 전에 들어갔던 방이면(서버에 내 별명이 있으면) 별명을 다시 묻지 않고 들어간다. 아니면 null.
export async function rejoinRoom(rawCode) {
  need();
  const code = normalizeCode(rawCode);
  if (!/^[A-Z0-9]{4}$/.test(code)) return null;
  let snap;
  try {
    snap = await F.get(F.ref(db, `${ROOMS}/${code}/members/${uid}`));
  } catch (e) {
    if (isPermission(e)) return null;        // 아직 이 방 사람이 아니다
    throw wrap(e, 'join');
  }
  const name = snap.exists() && snap.val() && snap.val().name;
  if (!name) return null;
  enterRoom(code, name);
  return { code, name };
}

// 방에서 나온다: 듣기를 멈추고 내 "들어와 있음" 표시를 지운다.
export function leaveRoom() {
  const r = room;
  if (!r) return;
  room = null;
  r.unsubs.forEach((u) => u());
  const connRef = F.ref(db, `${r.path}/online/${uid}/${r.connId}`);
  F.onDisconnect(connRef).cancel().catch(() => {});
  F.remove(connRef).catch(() => {});
  emit();
}

// ---------- ④ 말 보내기 ----------
export async function sendMessage(rawText) {
  need();
  const r = room;
  if (!r) throw wrap(codeError('room/not-in'), 'send');
  const text = String(rawText || '').trim();
  if (text.length < 1) throw wrap(codeError('text/empty'), 'send');
  if (text.length > 200) throw wrap(codeError('text/too-long'), 'send');
  const msgRef = F.push(F.ref(db, `${r.path}/messages`));
  r.pending.add(msgRef.key);                 // 서버가 받아 주기 전까지는 화면에 안 보인다
  try {
    await F.set(msgRef, { uid, name: r.name, text, at: F.serverTimestamp() }); // 보낸 시각은 서버 시각
  } catch (e) {
    throw wrap(e, 'send');
  } finally {
    r.pending.delete(msgRef.key);
    emit();
  }
  // 내 차례였으면 보낸 말을 끝말잇기 낱말로 낸다(대화에는 위에서 이미 올라갔다)
  if (room === r && r.state && r.state.turn === uid) await playWord(r, text);
}

// ---------- 끝말잇기: state 칸 ----------
// state = { v: 1, words: [{ w, uid, name }], turn: 차례인 사람 uid, miss: { uid, name, word, why, n } | 없음, n: 바뀐 횟수 }
// 여러 사람이 동시에 고쳐도 꼬이지 않게 transaction 으로 고친다.
// applyLocally: false → 서버가 받아 주기 전에는 내 화면에도 바뀌지 않는다.
function changeState(r, change) {
  return F.runTransaction(F.ref(db, `${r.path}/state`), (cur) => change(readState(cur)), { applyLocally: false });
}

async function playWord(r, rawText) {
  const word = cleanWord(rawText);
  try {
    await changeState(r, (st) => {
      if (st.turn !== uid) return undefined;   // 그 사이 차례가 바뀌었다 → 그냥 대화로 둔다
      const words = st.words.map((x) => x.w);
      const result = checkWord(words, word);
      st.n += 1;
      if (!result.ok) {
        st.miss = { uid, name: r.name, word: word.slice(0, 20), why: result.why, n: st.n }; // 줄에 넣지 않고 "다시!"
        return st;
      }
      st.words.push({ w: word, uid, name: r.name });
      st.turn = nextTurn(turnOrder(r), uid);
      st.miss = null;
      return st;
    });
  } catch (e) {
    throw wrap(e, 'game');
  }
}

// 새 게임: 낱말 줄을 비우고 누른 사람이 첫 차례
export async function startGame() {
  need();
  const r = room;
  if (!r) throw wrap(codeError('room/not-in'), 'game');
  try {
    await changeState(r, (st) => ({ v: 1, words: [], turn: uid, miss: null, n: st.n + 1 }));
  } catch (e) {
    throw wrap(e, 'game');
  }
}

// 차례인 사람이 나갔을 때: 들어와 있는 다음 사람에게 넘긴다
export async function passTurn() {
  need();
  const r = room;
  if (!r || !r.state || !r.state.turn) return;
  const from = r.state.turn;
  try {
    await changeState(r, (st) => {
      if (st.turn !== from) return undefined;  // 이미 누가 넘겼다
      const order = turnOrder(r);
      st.turn = order.includes(from) ? nextTurn(order, from) : nextAfter(r, from, order);
      st.miss = null;
      st.n += 1;
      return st;
    });
  } catch (e) {
    throw wrap(e, 'game');
  }
}

// 차례 순서: 지금 들어와 있는 사람을 별명 순(같으면 uid 순)으로
function turnOrder(r) {
  return Object.keys(r.members)
    .filter((id) => isOnline(r, id))
    .sort((a, b) => memberName(r, a).localeCompare(memberName(r, b), 'ko') || (a < b ? -1 : 1));
}

// 나간 사람(order 에 없음) 다음 사람: 그 사람 별명 뒤에 오는 첫 사람
function nextAfter(r, from, order) {
  const fromName = memberName(r, from);
  const after = order.find((id) => memberName(r, id).localeCompare(fromName, 'ko') > 0 || (memberName(r, id) === fromName && id > from));
  return after || order[0] || from;
}

function memberName(r, id) {
  const m = r.members[id];
  return (m && typeof m.name === 'string') ? m.name : '';
}

function isOnline(r, id) {
  let keys = Object.keys(r.online[id] || {});
  if (id === uid && r.connPending) keys = keys.filter((k) => k !== r.connId);
  return keys.length > 0;
}

// 서버에서 온 state 를 믿지 않고 모양을 맞춘다(규칙이 state 모양을 검사하지 않으므로)
function readState(raw) {
  const st = { v: 1, words: [], turn: null, miss: null, n: 0 };
  if (!raw || typeof raw !== 'object') return st;
  const list = Array.isArray(raw.words) ? raw.words : (raw.words && typeof raw.words === 'object' ? Object.values(raw.words) : []);
  st.words = list
    .filter((x) => x && typeof x.w === 'string')
    .map((x) => ({ w: x.w, uid: typeof x.uid === 'string' ? x.uid : '', name: typeof x.name === 'string' ? x.name : '' }));
  st.turn = typeof raw.turn === 'string' ? raw.turn : null;
  const m = raw.miss;
  if (m && typeof m === 'object' && typeof m.uid === 'string') {
    st.miss = {
      uid: m.uid,
      name: typeof m.name === 'string' ? m.name : '',
      word: typeof m.word === 'string' ? m.word : '',
      why: typeof m.why === 'string' ? m.why : '',
      n: Number(m.n) || 0,
    };
  }
  st.n = Number.isFinite(raw.n) ? raw.n : 0;
  return st;
}

// ---------- 방 안: 서버 값 듣기 ----------
function enterRoom(code, name) {
  leaveRoom();
  const r = {
    code, name,
    path: `${ROOMS}/${code}`,
    unsubs: [],
    members: {},
    online: {},
    messages: new Map(),
    pending: new Set(),
    connId: F.push(F.ref(db, '_')).key,      // 이 탭만의 번호(쓰기 없이 번호만 만든다)
    connPending: true,
    state: null,       // 끝말잇기(서버가 받아 준 것만)
  };
  room = r;
  const onErr = (e) => { if (room === r) report(e, 'read'); };

  r.unsubs.push(F.onValue(F.ref(db, `${r.path}/members`), (s) => { r.members = s.val() || {}; emit(); }, onErr));
  r.unsubs.push(F.onValue(F.ref(db, `${r.path}/online`), (s) => { r.online = s.val() || {}; emit(); }, onErr));
  r.unsubs.push(F.onValue(F.ref(db, `${r.path}/state`), (s) => { r.state = readState(s.val()); emit(); }, onErr));

  const q = F.query(F.ref(db, `${r.path}/messages`), F.orderByKey(), F.limitToLast(MESSAGE_LIMIT));
  const put = (s) => { r.messages.set(s.key, s.val()); emit(); };
  r.unsubs.push(F.onChildAdded(q, put, onErr));
  r.unsubs.push(F.onChildChanged(q, put, onErr));
  r.unsubs.push(F.onChildRemoved(q, (s) => { r.messages.delete(s.key); emit(); }, onErr));

  if (connected) registerPresence(r);
  emit();
}

// ③ 들어와 있음: 탭마다 online/{uid}/{탭 번호} 를 하나씩 둔다.
// 연결이 끊기면 서버가 그 탭 것만 지운다 → 탭 두 개 중 하나만 닫아도 남은 탭 덕분에 계속 들어와 있음.
async function registerPresence(r) {
  const connRef = F.ref(db, `${r.path}/online/${uid}/${r.connId}`);
  r.connPending = true;
  emit();
  try {
    await F.onDisconnect(connRef).remove();
    await F.set(connRef, true);
    if (room === r) { r.connPending = false; emit(); }
  } catch (e) {
    if (room === r) report(e, 'online');
  }
}

// 화면에 넘길 값: 서버가 받아 준 것만
let emitQueued = false;
function emit() {
  if (emitQueued) return;
  emitQueued = true;
  queueMicrotask(() => {
    emitQueued = false;
    hooks.onRoom && hooks.onRoom(buildView());
  });
}

function buildView() {
  const r = room;
  if (!r) return null;
  const members = Object.entries(r.members).map(([id, m]) => ({
    uid: id,
    name: (m && typeof m.name === 'string') ? m.name : '(이름 없음)',
    me: id === uid,
    online: isOnline(r, id),
  })).sort((a, b) => (b.online - a.online) || a.name.localeCompare(b.name, 'ko'));

  const messages = [...r.messages.entries()]
    .filter(([k, m]) => !r.pending.has(k) && m && typeof m.at === 'number')
    .map(([k, m]) => ({
      key: k,
      uid: m.uid,
      name: String(m.name || ''),
      text: String(m.text || ''),
      at: m.at,
      me: m.uid === uid,
    }))
    .sort((a, b) => (a.at - b.at) || (a.key < b.key ? -1 : 1));

  let game = null;
  if (r.state) {
    const st = r.state;
    const turnName = st.turn ? (memberName(r, st.turn) || '(이름 없음)') : '';
    game = {
      words: st.words,
      turn: st.turn,
      turnName,
      myTurn: st.turn === uid,
      turnOnline: st.turn ? isOnline(r, st.turn) : false,
      miss: st.miss,
      n: st.n,
    };
  }
  return { code: r.code, name: r.name, members, messages, game };
}

// ---------- 도움 함수 ----------
export function normalizeCode(raw) {
  return String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function randomCode() {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
}

function need() {
  if (!F || !db || !uid) throw wrap(codeError('app/not-ready'), 'init');
}

function codeError(code) {
  return Object.assign(new Error(code), { code });
}

function isPermission(e) {
  const s = `${(e && e.code) || ''} ${(e && e.message) || ''}`.toLowerCase();
  return s.includes('permission_denied') || s.includes('permission-denied') || s.includes('permission denied');
}

function isOffline(e) {
  const s = `${(e && e.message) || ''}`.toLowerCase();
  return s.includes('client is offline') || s.includes('offline');
}

function wrap(e, where) {
  return Object.assign(new Error(explainError(e, where)), { code: (e && e.code) || '', explained: true });
}

function report(e, where) {
  hooks.onError && hooks.onError(e && e.explained ? e.message : explainError(e, where));
}

// ---------- 오류 글 (화면에 그대로 보여 준다) ----------
export function explainError(err, where) {
  if (err && err.explained) return err.message;
  let code = (err && err.code) || '';
  if (isPermission(err)) code = 'PERMISSION_DENIED';
  else if (!code && isOffline(err)) code = 'offline';
  const reasons = {
    'auth/operation-not-allowed': '익명 로그인이 꺼져 있어요. 선생님께 Firebase 콘솔의 Authentication > 로그인 방법에서 "익명"을 켜 달라고 말해 주세요.',
    'auth/admin-restricted-operation': '익명 로그인이 꺼져 있어요. 선생님께 Firebase 콘솔의 Authentication > 로그인 방법에서 "익명"을 켜 달라고 말해 주세요.',
    'auth/network-request-failed': '인터넷에 연결되지 않았어요. 연결을 확인하고 새로고침해 주세요.',
    'auth/too-many-requests': '짧은 시간에 너무 많이 시도했어요. 조금 있다가 새로고침해 주세요.',
    'auth/invalid-api-key': 'Firebase 설정값(apiKey)이 맞지 않아요. chat.js 의 설정값을 확인해 주세요.',
    'PERMISSION_DENIED': {
      create: '보안 규칙에 막혔어요. 그 방 코드가 이미 쓰이고 있거나, 로그인이 아직 안 됐어요.',
      join: '보안 규칙에 막혔어요. 별명은 1~10글자여야 하고, 있는 방이어야 해요.',
      send: '보안 규칙에 막혔어요. 이 방 사람으로 들어와 있는지, 말이 1~200글자인지 확인해 주세요.',
      read: '이 방을 볼 권한이 없어요. 방 코드와 별명을 적고 다시 들어가 주세요.',
      online: '"들어와 있음" 표시를 쓰지 못했어요. 방에서 나갔다가 다시 들어가 주세요.',
      game: '끝말잇기 칸(state)을 고치지 못했어요. 이 방 사람으로 들어와 있는지 확인해 주세요.',
    }[where] || '보안 규칙에 막혔어요.',
    'offline': '서버에 연결되어 있지 않아요. 인터넷을 확인해 주세요.',
    'app/sdk-load-failed': 'Firebase 를 불러오지 못했어요. 인터넷을 확인하고 새로고침해 주세요.',
    'app/not-ready': '아직 로그인 중이에요. 잠깐 뒤에 다시 눌러 주세요.',
    'room/no-code': '빈 방 코드를 찾지 못했어요. 한 번 더 눌러 주세요.',
    'room/bad-code': '방 코드는 영어 대문자와 숫자 네 글자예요.',
    'room/not-found': '그런 방이 없어요. 방 코드를 다시 확인해 주세요.',
    'room/not-in': '방에 들어간 뒤에 보낼 수 있어요.',
    'name/empty': '별명을 적어 주세요.',
    'name/too-long': '별명은 10글자까지예요.',
    'text/empty': '보낼 말을 적어 주세요.',
    'text/too-long': '한 번에 200글자까지 보낼 수 있어요.',
  };
  const base = {
    init: 'Firebase 에 연결하지 못했어요.', login: '익명 로그인에 실패했어요.', create: '방을 만들지 못했어요.',
    join: '방에 들어가지 못했어요.', send: '말을 보내지 못했어요.', read: '방 내용을 받아 오지 못했어요.',
    online: '들어와 있음 표시에 실패했어요.', game: '끝말잇기를 고치지 못했어요.',
  }[where] || '문제가 생겼어요.';
  const userMistake = /^(room\/bad-code|room\/not-found|room\/not-in|name\/|text\/)/.test(code);
  if (userMistake) return reasons[code];
  const why = reasons[code] || `알 수 없는 오류예요${err && err.message ? ': ' + String(err.message).slice(0, 100) : ''}.`;
  return `${base} ${why}${code ? ` (오류 코드: ${code})` : ''}`;
}
