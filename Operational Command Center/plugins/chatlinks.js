// Private chat profile links, as in group chats (faction, company): each message from the other player
// starts with "Name:" as a green profile link (Torn green, same in all private chats), with Torn's own
// faction-chat sender classes (copied from an open group chat when one is on the page).
// Data: the chat window id, which Torn sets to the other player's id, and the name in the header. No API call.

const PROFILE = 'https://www.torn.com/profiles.php?XID=';

function privateWindows() {
  const root = document.getElementById('chatRoot');
  if (!root) return [];
  return Array.from(root.querySelectorAll('[id]')).filter((n) => /^\d+$/.test(n.id));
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
    const who = (name.getAttribute('title') || name.textContent || '').trim();
    if (who) addSenders(w, who);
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
  about: 'Private chats: his name on each message, as a profile link.',
  access: 'public',
  start,
  css: `
    .occ-pl-sender{margin-right:4px;color:var(--default-green-color,#82c91e) !important}
  `,
};
