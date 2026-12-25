// Private chat profile links, as in group chats (faction, company):
// - each message from the other player starts with "Name:" as a link to the profile, with Torn's own
//   faction-chat sender classes (copied from an open group chat when one is on the page);
// - the player name in the private chat header opens the profile too.
// Header click = same tab; Ctrl/Cmd-click or middle-click = new tab.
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
  // Torn re-renders the header and can drop the class, so set all marks on each pass.
  if (name.dataset.occPl !== xid) name.dataset.occPl = xid;
  if (!name.classList.contains('occ-pl')) name.classList.add('occ-pl');
  if (name.getAttribute('role') !== 'link') name.setAttribute('role', 'link');
  if (name.getAttribute('tabindex') !== '0') name.setAttribute('tabindex', '0');
}

// One capture listener on window runs before Torn's own handlers (React, drag, minimize, options menu),
// so Torn never sees a press on the name.
function nameOf(e) {
  const t = e.target;
  const n = t && t.closest ? t.closest('.occ-pl') : null;
  return n && n.dataset.occPl ? n : null;
}

function guard() {
  const block = (e) => {
    if (nameOf(e)) e.stopImmediatePropagation();
  };
  ['pointerdown', 'mousedown', 'touchstart', 'pointerup', 'mouseup', 'touchend'].forEach((t) =>
    window.addEventListener(t, block, { capture: true, passive: true }),
  );
  window.addEventListener('click', (e) => {
    const n = nameOf(e);
    if (!n || e.button !== 0) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    open(n.dataset.occPl, e.ctrlKey || e.metaKey || e.shiftKey);
  }, true);
  window.addEventListener('auxclick', (e) => {
    const n = nameOf(e);
    if (!n || e.button !== 1) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    open(n.dataset.occPl, true);
  }, true);
  window.addEventListener('keydown', (e) => {
    const n = nameOf(e);
    if (!n || e.key !== 'Enter') return;
    e.stopImmediatePropagation();
    e.preventDefault();
    open(n.dataset.occPl, e.ctrlKey || e.metaKey);
  }, true);
}

// Torn's faction-chat sender link classes (page save 25 Dec 2026). A live group chat on the page wins,
// because Torn renames the hashed classes on each build.
const SENDER_FALLBACK = 'root___aUDiv link2___RNMFX hrefLink___qh28H sender___Y7LNO regular___KnPF1 clickable___bBuWO';

function senderClass() {
  const live = document.querySelector('#chatRoot span[class*="senderContainer___"] > a[class*="sender___"]');
  const c = live ? live.className.replace(/\bocc-pl-sender\b/g, '').trim() : SENDER_FALLBACK;
  return c + ' occ-pl-sender';
}

function addSenders(w, who) {
  const msgs = w.querySelectorAll(
    '[class*="virtualItem___"] > div[class*="root___"]:not([class*="self___"]) > [class*="box___"] > p[class*="message___"]',
  );
  if (!msgs.length) return;
  const cls = senderClass();
  msgs.forEach((p) => {
    const old = p.querySelector(':scope > a.occ-pl-sender');
    if (old && old.textContent === who + ':' && old === p.firstChild) return;
    if (old) old.remove();
    const a = document.createElement('a');
    a.className = cls;
    a.href = PROFILE + w.id;
    a.textContent = who + ':';
    p.insertBefore(a, p.firstChild);
  });
}

function paint() {
  if (document.hidden) return;
  privateWindows().forEach((w) => {
    const name = w.querySelector('button[class*="header___"] [class*="title___"]');
    if (!name) return;
    wire(name, w.id);
    const who = (name.getAttribute('title') || name.textContent || '').trim();
    if (who) addSenders(w, who);
  });
}

function start() {
  guard();
  let queued = false;
  const later = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      paint();
    });
  };
  new MutationObserver(later).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  document.addEventListener('visibilitychange', later);
  later();
}

export default {
  id: 'chatlinks',
  label: 'Private Chat Profile Links',
  about: 'Private chats: his name on each message, as a profile link.',
  access: 'public',
  start,
  css: `
    .occ-pl{cursor:pointer}
    .occ-pl:hover,.occ-pl:focus-visible{text-decoration:underline}
    .occ-pl-sender{margin-right:4px}
  `,
};
