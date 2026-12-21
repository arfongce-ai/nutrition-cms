// 공통 fetch 재시도 모듈 (2026-12-21 브랜드 임포터 실패 수정).
// - 일부 공식 사이트(커피빈 등)는 기본 헤더/간헐적 연결 끊김으로 실패해
//   브라우저 헤더 + 지수 백오프 재시도가 필요하다.
// - 403(해외 IP·봇 차단, 컴포즈/크리스피크림)은 재시도해도 풀리지 않으므로
//   BrandSourceBlockedError로 구분해 호출부가 "경고만 남기고 기존 데이터 유지"로
//   처리할 수 있게 한다. 매일 자동점검이 차단 때문에 실패로 끝나지 않게 하기 위함.

export const BROWSER_HEADERS = {
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'accept-language': 'ko-KR,ko;q=0.9,en;q=0.8',
  'user-agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

export class BrandSourceBlockedError extends Error {
  constructor(url, status) {
    super(`공식 사이트 접속이 차단됐습니다(HTTP ${status}): ${url}`);
    this.name = 'BrandSourceBlockedError';
    this.url = url;
    this.status = status;
    this.blocked = true;
  }
}

export function isBlockedError(error) {
  return Boolean(error && (error.blocked === true || error.status === 403));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 네트워크 오류·429·5xx는 재시도, 403은 즉시 차단 오류, 그 외 4xx는 즉시 실패.
export async function fetchWithRetry(url, options = {}) {
  const {
    attempts = 5,
    baseDelayMs = 800,
    headers = {},
    fetchImpl = fetch,
    sleepImpl = sleep,
    onRetry = null,
  } = options;

  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetchImpl(url, { headers: { ...BROWSER_HEADERS, ...headers } });
      if (response.ok) return response;
      if (response.status === 403) throw new BrandSourceBlockedError(url, response.status);
      const httpError = new Error(`HTTP ${response.status}: ${url}`);
      httpError.status = response.status;
      if (response.status !== 429 && response.status < 500) throw httpError;
      lastError = httpError;
    } catch (error) {
      if (isBlockedError(error) || (error.status && error.status !== 429 && error.status < 500)) {
        throw error;
      }
      lastError = error;
    }
    if (attempt < attempts) {
      const delayMs = baseDelayMs * 2 ** (attempt - 1);
      onRetry?.({ url, attempt, attempts, delayMs, error: lastError });
      await sleepImpl(delayMs);
    }
  }
  throw lastError ?? new Error(`요청 실패: ${url}`);
}

export async function fetchTextWithRetry(url, options = {}) {
  const { encoding = 'utf-8', ...rest } = options;
  const response = await fetchWithRetry(url, rest);
  return new TextDecoder(encoding).decode(await response.arrayBuffer());
}

// 차단 시 경고만 남기고 정상 종료시키는 공통 처리. 반환값 true면 호출부는
// 데이터 파일을 건드리지 않고 그대로 끝내면 된다(기존 데이터 유지).
export function reportBlockedAndSkip(brandLabel, error) {
  console.log(`::warning::${brandLabel} 공식 사이트 접속 차단(HTTP ${error.status ?? 403}) — 기존 데이터 유지, 이번 점검은 건너뜀. 국내 실행 환경이 필요합니다.`);
  console.log(JSON.stringify({ ok: false, blocked: true, brand: brandLabel, status: error.status ?? 403, skipped: true }, null, 2));
  return true;
}
