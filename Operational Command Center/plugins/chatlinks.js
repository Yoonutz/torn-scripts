// Private chat profile links: the player name in a private (1:1) chat header opens that player's
// profile, as the sender names do in faction chat. Click = same tab; Ctrl/Cmd-click or middle-click = new tab.
// Data: the chat window id, which Torn sets to the other player's id. No API call.
// The name keeps Torn's own font and color; only the cursor and a hover underline change.
// The click never reaches the header, so it does not minimize or drag the window.

const PROFILE = 'https://www.torn.com/profiles.php?XID=';

function privateWindows() {
  const root = document.getElementById('chatRoot');
  if (!root) return [];
  return Array.from(root.querySelectorAll('[id]')).filter((n) => /^\d+$/.test(n.id));
}

function open(xid, newTab) {
  const url = PROFILE + xid;
  if (newTab) window.open(url, '_blank', 'noopener');
  else location.href = url;
}

function wire(name, xid) {
  if (name.dataset.occPl === xid) return;
  const fresh = !name.dataset.occPl;
  name.dataset.occPl = xid;
  name.classList.add('occ-pl');
  name.setAttribute('role', 'link');
  name.setAttribute('tabindex', '0');
  if (!fresh) return;
  const stop = (e) => e.stopPropagation();
  ['pointerdown', 'mousedown', 'touchstart', 'mouseup', 'pointerup'].forEach((t) => name.addEventListener(t, stop));
  name.addEventListener('click', (e) => {
    e.stopPropagation();
    e.preventDefault();
    open(name.dataset.occPl, e.ctrlKey || e.metaKey || e.shiftKey);
  });
  name.addEventListener('auxclick', (e) => {
    if (e.button !== 1) return;
    e.stopPropagation();
    e.preventDefault();
    open(name.dataset.occPl, true);
  });
  name.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.stopPropagation();
    e.preventDefault();
    open(name.dataset.occPl, e.ctrlKey || e.metaKey);
  });
}

function paint() {
  if (document.hidden) return;
  privateWindows().forEach((w) => {
    const name = w.querySelector('button[class*="header___"] [class*="title___"]');
    if (name) wire(name, w.id);
  });
}

function start() {
  let queued = false;
  const later = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      paint();
    });
  };
  new MutationObserver(later).observe(document.body, { childList: true, subtree: true });
  document.addEventListener('visibilitychange', later);
  later();
}

export default {
  id: 'chatlinks',
  label: 'Private Chat Profile Links',
  about: 'Private chats: the name in the header opens the profile.',
  access: 'public',
  start,
  css: `
    .occ-pl{cursor:pointer}
    .occ-pl:hover,.occ-pl:focus-visible{text-decoration:underline}
  `,
};
