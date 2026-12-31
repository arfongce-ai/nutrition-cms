// 새 서비스워커가 화면을 넘겨받으면 새로고침해 새 버전을 띄운다.
// 단, 처음 접속한 기기의 "첫 설치"는 새 버전이 아니므로 새로고침하지 않는다.
// 첫 설치 때 새로고침하면 QR·링크로 막 들어온 회원의 1회용 연결코드 교환이
// 중간에 끊겨, 코드는 사용 처리됐는데 연결은 안 된 상태가 된다.
export function reloadOnServiceWorkerUpdate(container, reload) {
  let controlled = Boolean(container.controller);
  let refreshing = false;
  container.addEventListener('controllerchange', () => {
    if (!controlled) {
      controlled = true;
      return;
    }
    if (refreshing) return;
    refreshing = true;
    reload();
  });
}
