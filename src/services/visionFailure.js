// 사진 인식 요청이 실패한 이유를 회원이 이해할 문구로 바꾼다.
// "사진에 음식이 없음"(정상 응답 + 빈 목록)과 "분석 자체가 실패함"을 화면에서 구분하기 위한 용도다.
const FAILURES = {
  quota: { message: '오늘 쓸 수 있는 사진 분석 횟수를 다 썼어요. 아래에서 음식 이름을 직접 입력해 주세요.', canRetry: false },
  unavailable: { message: '지금은 사진 분석을 쓸 수 없어요. 아래에서 음식 이름을 직접 입력해 주세요.', canRetry: false },
  timeout: { message: '사진 분석이 오래 걸려서 멈췄어요. 다시 분석하거나 음식 이름을 직접 입력해 주세요.', canRetry: true },
  failed: { message: '사진 분석에 실패했어요. 음식이 없는 게 아니라 분석이 안 된 거예요. 다시 분석하거나 음식 이름을 직접 입력해 주세요.', canRetry: true },
};

export function createVisionFailure(kind) {
  const known = FAILURES[kind] ? kind : 'failed';
  return { kind: known, ...FAILURES[known] };
}

/** 서버 응답을 실패 정보로 바꾼다. 정상 응답이면 null. */
export function readVisionFailure(status, result) {
  if (status === 429 || result?.code === 'ai_free_quota_exceeded') return createVisionFailure('quota');
  if (result?.code === 'vision_not_configured') return createVisionFailure('unavailable');
  if (status < 200 || status >= 300 || result?.ok !== true) return createVisionFailure('failed');
  return null;
}
