const INITIALS = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
const HANGUL_START = 0xac00;
const SYLLABLES_PER_INITIAL = 21 * 28;

// 초성 추출 유틸리티 함수
export function getHangulInitials(str: string): string {
  return Array.from(str)
    .map((char) => {
      const code = char.charCodeAt(0) - HANGUL_START;
      if (code < 0 || code >= INITIALS.length * SYLLABLES_PER_INITIAL) return char;
      const initialIndex = Math.floor(code / SYLLABLES_PER_INITIAL);
      return INITIALS[initialIndex];
    })
    .join("");
}

// 라켓 모델명 상한에 맞춰 초성 검색에서만 정규식 크기를 제한한다.
const MAX_SEARCH_INITIALS = 80;

export function getHangulInitialSearch(query: string) {
  const initials = query.replace(/ /g, "");
  if (!initials) return null;
  for (const char of initials) {
    if (!INITIALS.includes(char)) return null;
  }
  if (initials.length > MAX_SEARCH_INITIALS) return { tooLong: true };

  // 저장된 초성 자체와 완성형 음절을 모두 허용하고, 사이에는 일반 공백만 허용한다.
  const pattern = Array.from(initials, (char) => {
    const start = HANGUL_START + INITIALS.indexOf(char) * SYLLABLES_PER_INITIAL;
    const end = start + SYLLABLES_PER_INITIAL - 1;
    return `[${char}${String.fromCharCode(start)}-${String.fromCharCode(end)}]`;
  }).join(" *");
  return { pattern };
}
