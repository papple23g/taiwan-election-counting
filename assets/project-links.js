(async () => {
  const stars = document.querySelector('.project-stars');
  if (!stars) return;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4000);
  try {
    const response = await fetch('https://api.github.com/repos/papple23g/taiwan-election-counting', {
      signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer'
    });
    if (!response.ok) return;
    const {stargazers_count: count} = await response.json();
    if (!Number.isSafeInteger(count) || count < 0) return;
    const label = count.toLocaleString('zh-TW');
    stars.querySelector('span').textContent = label;
    stars.parentElement.setAttribute('aria-label', 'GitHub 原始碼，' + label + ' 顆星（另開分頁）');
    stars.hidden = false;
  } catch {
    // 星數無法讀取時，頁首的兩個連結仍可使用。
  } finally {
    clearTimeout(timeout);
  }
})();
