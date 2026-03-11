import { mountPanel } from '../ui/panel-root.js';
import { getVideoIdFromUrl } from './youtube.js';
import '../ui/styles/panel.css';

function observeNavigation() {
  let lastVideoId: string | null = null;

  const check = () => {
    const vid = getVideoIdFromUrl(window.location.href);
    if (vid && vid !== lastVideoId) {
      lastVideoId = vid;
      mountPanel();
      window.dispatchEvent(new CustomEvent('u2:video-change', { detail: { videoId: vid } }));
    }
  };

  // initial
  check();
  const observer = new MutationObserver(check);
  observer.observe(document.body, { childList: true, subtree: true });
  window.addEventListener('yt-navigate-finish', check as EventListener);
}

observeNavigation();
