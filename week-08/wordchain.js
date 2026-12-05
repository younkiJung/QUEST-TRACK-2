// week-08 끝말잇기 규칙 · 서버와 주고받지 않는다. 낱말이 맞는지와 다음 차례만 계산한다.

// 낱말: 띄어쓰기 없이 한글(가~힣) 2글자 이상, 10글자 이하
export const WORD_MIN = 2;
export const WORD_MAX = 10;

export function cleanWord(raw) {
  return String(raw || '').trim();
}

export function isWordShape(word) {
  return new RegExp(`^[가-힣]{${WORD_MIN},${WORD_MAX}}$`).test(word);
}

export function lastLetter(word) {
  return word ? word[word.length - 1] : '';
}

// words: 지금 낱말 줄(문자열 배열). 맞으면 { ok: true }, 아니면 { ok: false, why }
export function checkWord(words, word) {
  if (!isWordShape(word)) return { ok: false, why: `띄어쓰기 없는 한글 낱말(${WORD_MIN}~${WORD_MAX}글자)이 아니에요` };
  const prev = words[words.length - 1];
  if (prev && word[0] !== lastLetter(prev)) return { ok: false, why: `"${lastLetter(prev)}"(으)로 시작해야 해요` };
  if (words.includes(word)) return { ok: false, why: '이미 나온 낱말이에요' };
  return { ok: true };
}

// order: 차례를 도는 사람들 uid 순서(지금 들어와 있는 사람). current 다음 사람을 돌려준다.
export function nextTurn(order, current) {
  if (!order.length) return current;
  const i = order.indexOf(current);
  return order[(i + 1) % order.length];
}
