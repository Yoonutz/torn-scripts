// Torn's own game layout. Pages without it (scheduled maintenance, Cloudflare checks, errors) show
// no script UI: the root and every node with PAGE_ONLY stay hidden there. Pure CSS, so it follows
// the page without a timer. Seen in torn-html/: game pages have #mainContainer, #header-root,
// #sidebarroot and #chatRoot; the maintenance page (2026-12-15) has none of them.
export const PAGE_ONLY = 'occ-page';
export const GAME_LAYOUT = '#mainContainer,#header-root,#sidebarroot,#chatRoot';

export function pageGateCss(rootSel) {
  return 'html:not(:has(' + GAME_LAYOUT + ')) :is(' + rootSel + ',.' + PAGE_ONLY + '){display:none!important}';
}
