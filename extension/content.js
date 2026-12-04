const MAX_TEXT = 12000;
function clean(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}
function collect() {
  const main = document.querySelector('main, article, [role="main"], .markdown-body') || document.body;
  const headings = [...document.querySelectorAll('h1,h2,h3')].slice(0, 30).map(x => clean(x.innerText)).filter(Boolean);
  const meta = [...document.querySelectorAll('meta[name="description"], meta[property="og:description"], meta[property="og:title"]')]
    .map(x => clean(x.content)).filter(Boolean).slice(0, 6);
  const selection = clean(window.getSelection?.()?.toString());
  let text = clean(main?.innerText || '');
  if (text.length > MAX_TEXT) text = text.slice(0, MAX_TEXT);
  return {
    title: document.title || location.href,
    headings,
    meta,
    text,
    selection,
    capturedAt: new Date().toISOString()
  };
}
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'collect_context') {
    sendResponse(collect());
  }
  return true;
});
