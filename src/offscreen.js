// K's offscreen page: what the background worker can't do itself - the clipboard, 30 s after a
// recovery phrase or private key was copied (audit EXT-003). An offscreen page can't take focus, so
// it clears through a copy command whose copy event puts an empty string on the clipboard. (It read
// balances for Trestly's site too, until Trestly closed, K iOS cf8b57dd.) Nothing secret is here: no
// vault, no key (an offscreen page has no extension storage at all, only runtime messages).

const api = globalThis.chrome?.runtime ? globalThis.chrome : globalThis.browser;

function clearClipboard() {
  const onCopy = (event) => {
    event.clipboardData.setData("text/plain", "");
    event.preventDefault();
  };
  document.addEventListener("copy", onCopy);
  try { document.execCommand("copy"); } finally { document.removeEventListener("copy", onCopy); }
}

api.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender?.id !== api.runtime.id) return false;
  if (message?.type === "offscreen-clear-clipboard") {
    clearClipboard();
    sendResponse({ cleared: true });
    return false;
  }
  return false;
});
