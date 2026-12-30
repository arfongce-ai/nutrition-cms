// 한끼코치 공개 API 인증 (P0, 2026-12-30)
// vision-analyze/recognition-feedback/recognition-events는 그동안 인증이 없어
// 주소만 알면 누구나 Workers AI 무료 한도(가짐이와 공유)와 유료 fallback,
// D1 사진 저장을 쓸 수 있었다. 회원은 이미 CMS 연결코드 교환으로
// connectionToken을 갖고 있으므로(운영 VITE_REQUIRE_MEMBER_LINK=true),
// 그 토큰을 CMS의 기존 이용권한 확인 API(/api/nutrition-session)로
// 서버에서 검증한 뒤에만 진행한다. 새 비밀값·공유 키를 만들지 않고,
// 회원 식별자는 응답에서 꺼내 쓰거나 저장·기록하지 않는다.
// 검증 실패·CMS 무응답이면 닫힌 쪽으로 실패한다(AI/DB를 쓰지 않음).
const DEFAULT_CMS_API_BASE = 'https://momgagym-cms2.pages.dev';
const AUTH_CHECK_TIMEOUT_MS = 3000;

export async function verifyMemberConnection(request, env = {}, fetchImpl = globalThis.fetch) {
  const authorization = request.headers.get('authorization') || '';
  if (!/^Bearer\s+\S+$/.test(authorization)) {
    return { ok: false, status: 401, code: 'AUTH_REQUIRED', message: '센터 회원 연결 후 이용할 수 있습니다.' };
  }
  const base = String(env.CMS_API_BASE || DEFAULT_CMS_API_BASE).replace(/\/$/, '');
  let response;
  try {
    response = await fetchImpl(`${base}/api/nutrition-session`, {
      headers: { authorization },
      signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout
        ? AbortSignal.timeout(AUTH_CHECK_TIMEOUT_MS)
        : undefined,
    });
  } catch {
    return { ok: false, status: 503, code: 'AUTH_CHECK_FAILED', message: '이용권한 확인에 실패했습니다. 잠시 후 다시 시도하세요.' };
  }
  const data = await response.json().catch(() => ({}));
  if (response.ok && data?.ok) return { ok: true };
  if (response.status === 401 || response.status === 403) {
    return {
      ok: false,
      status: response.status,
      code: data?.code || 'LINK_INVALID',
      message: data?.message || '연결이 해제되었습니다. 센터에 문의해 다시 연결해주세요.',
    };
  }
  return { ok: false, status: 503, code: 'AUTH_CHECK_FAILED', message: '이용권한 확인에 실패했습니다. 잠시 후 다시 시도하세요.' };
}
