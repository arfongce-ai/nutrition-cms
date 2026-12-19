// 배포 후에도 이미 열려 있던 화면(SPA)은 옛 번들을 계속 들고 있다.
// sw.js 가 바뀌지 않은 배포에서는 서비스워커 갱신도 일어나지 않으므로,
// 진입 HTML 의 번들 해시를 직접 비교해 새 버전이 있으면 알려준다.

export function extractBundlePath(html) {
  if (typeof html !== 'string') return null;
  const match = html.match(/\/assets\/index-[A-Za-z0-9_-]+\.js/);
  return match ? match[0] : null;
}

export function isNewBundleAvailable(currentBundlePath, latestHtml) {
  const latest = extractBundlePath(latestHtml);
  if (!currentBundlePath || !latest) return false;
  return latest !== currentBundlePath;
}

export function currentBundlePath(documentLike = globalThis.document) {
  const scripts = documentLike?.querySelectorAll?.('script[src]') || [];
  for (const script of scripts) {
    const path = extractBundlePath(script.getAttribute?.('src') || script.src || '');
    if (path) return path;
  }
  return null;
}

let bannerShown = false;

function showUpdateBanner() {
  if (bannerShown || typeof document === 'undefined') return;
  bannerShown = true;
  const banner = document.createElement('div');
  banner.setAttribute('role', 'status');
  banner.style.cssText = [
    'position:fixed', 'left:12px', 'right:12px', 'bottom:12px', 'z-index:9999',
    'display:flex', 'gap:8px', 'align-items:center', 'justify-content:space-between',
    'padding:12px 14px', 'border-radius:14px', 'background:#064e3b', 'color:#fff',
    'font-size:14px', 'font-weight:700', 'box-shadow:0 8px 24px rgba(0,0,0,.25)',
  ].join(';');
  const text = document.createElement('span');
  text.textContent = '새 버전이 있어요. 기록 중이면 마치고 눌러주세요.';
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = '새로고침';
  button.style.cssText = 'flex:none;padding:8px 14px;border:0;border-radius:10px;background:#fff;color:#064e3b;font-weight:800;cursor:pointer';
  button.addEventListener('click', () => window.location.reload());
  const close = document.createElement('button');
  close.type = 'button';
  close.setAttribute('aria-label', '닫기');
  close.textContent = '×';
  close.style.cssText = 'flex:none;padding:4px 8px;border:0;background:transparent;color:#fff;font-size:18px;cursor:pointer';
  close.addEventListener('click', () => banner.remove());
  banner.append(text, button, close);
  document.body.appendChild(banner);
}

export async function checkForAppUpdate(fetchImpl = globalThis.fetch) {
  try {
    const current = currentBundlePath();
    if (!current || !fetchImpl) return false;
    const response = await fetchImpl('/', { cache: 'no-store' });
    if (!response.ok) return false;
    const html = await response.text();
    if (!isNewBundleAvailable(current, html)) return false;
    showUpdateBanner();
    return true;
  } catch {
    return false;
  }
}

// 앱을 다시 앞으로 가져올 때(탭 전환·홈 화면 앱 복귀)마다 확인한다.
// 기록 중인 화면을 강제로 새로고침하지 않고 배너로만 알린다.
export function watchForAppUpdate() {
  if (typeof document === 'undefined') return;
  const check = () => {
    if (document.visibilityState === 'visible') checkForAppUpdate();
  };
  document.addEventListener('visibilitychange', check);
  window.addEventListener('focus', check);
}
