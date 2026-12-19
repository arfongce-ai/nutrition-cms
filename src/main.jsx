import React from 'react';
import ReactDOM from 'react-dom/client';
import AppGate from './AppGate.jsx';
import { watchForAppUpdate } from './services/appUpdate.js';
import './styles/index.css';

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <AppGate />
  </React.StrictMode>,
);

// sw.js 가 바뀌지 않은 배포에서는 서비스워커 갱신이 일어나지 않아
// 이미 열려 있던 화면이 옛 번들을 계속 들고 있다. 번들 해시를 직접
// 비교해 새 버전이 있으면 배너로 알린다 (강제 새로고침 없음).
if (import.meta.env.PROD) {
  watchForAppUpdate();
}

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (refreshing) return;
      refreshing = true;
      window.location.reload();
    });

    navigator.serviceWorker
      .register('/sw.js')
      .then((registration) => {
        registration.update();
        if (registration.waiting) {
          registration.waiting.postMessage({ type: 'SKIP_WAITING' });
        }
        registration.addEventListener('updatefound', () => {
          const worker = registration.installing;
          worker?.addEventListener('statechange', () => {
            if (worker.state === 'installed' && navigator.serviceWorker.controller) {
              worker.postMessage({ type: 'SKIP_WAITING' });
            }
          });
        });
        // 앱을 다시 앞으로 가져올 때 서비스워커 갱신도 다시 확인한다.
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') registration.update();
        });
      })
      .catch((error) => {
        console.warn('[pwa] service worker registration failed', error);
      });
  });
}
