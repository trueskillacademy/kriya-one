// The OS view's icons. Kriya's own artwork, drawn here as SVG; nothing is loaded.
//   iconHtml(name)   an app's picture, as <img class="app-ic">. Names: files, presentation, sheets, document, whiteboard,
//                    workforce, browser, music, settings, hum, homeaudio, studio3d, lesson, narration, temps, instagram,
//                    mail, code, phone, download;
//                    'new:<shape>:<colour>' (NEW_GLYPH, NEW_COL: what a person can pick for a new app);
//                    'making': the app's own icon is still being drawn; a PNG as data: (the icon Kriya drew) is itself;
//                    'app:<letter>:<colour>'; any other name: the plain tile with its first letter.
//   toolIcon(slug, name)   the name for an installed tool
//   glyph(name)      a small line icon, as markup (web/icons.js, and a few of the desktop's own)
import { icon } from '../icons.js';

// ================= App icons: one family =================
// Same tile, same light from the top left, one solid object per icon with a soft shadow.
const tile = (c, inner, extra = '') => {
  const stops = c.map((x, i) => `<stop offset="${i / (c.length - 1)}" stop-color="${x}"/>`).join('');
  return 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="128" height="128"><defs>
<linearGradient id="b" x1=".15" y1="0" x2=".85" y2="1">${stops}</linearGradient>
<radialGradient id="h" cx=".25" cy="0" r=".95"><stop offset="0" stop-color="#fff" stop-opacity=".5"/><stop offset=".6" stop-color="#fff" stop-opacity="0"/></radialGradient>
<linearGradient id="p" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#DFE6F5"/></linearGradient>
<linearGradient id="a" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFD978"/><stop offset="1" stop-color="#F5A524"/></linearGradient>
<linearGradient id="e" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".65"/><stop offset=".4" stop-color="#fff" stop-opacity=".08"/><stop offset="1" stop-color="#000" stop-opacity=".22"/></linearGradient>
<filter id="s" x="-30%" y="-30%" width="160%" height="170%"><feDropShadow dx="0" dy="2" stdDeviation="1.8" flood-color="#0B1030" flood-opacity=".38"/></filter>${extra}</defs>
<rect width="64" height="64" rx="16" fill="url(#b)"/><rect width="64" height="64" rx="16" fill="url(#h)"/>${inner}
<rect x=".6" y=".6" width="62.8" height="62.8" rx="15.4" fill="none" stroke="url(#e)" stroke-width="1.2"/></svg>`);
};
const person = (x, y, r, fill) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/><path d="M${x - r * 1.75} ${y + r * 3.5}c0-${r * 2.9} ${r * 3.5}-${r * 2.9} ${r * 3.5} 0z" fill="${fill}" stroke="${fill}" stroke-width="1.5" stroke-linejoin="round"/>`;

const ART = {
  files: tile(['#6CCBFF', '#1B5FDC'], `<g filter="url(#s)"><path d="M11 21a4 4 0 0 1 4-4h10.500l4.500 5H49a4 4 0 0 1 4 4v6H11z" fill="#DB860A"/><rect x="16" y="21.500" width="32" height="18" rx="2" fill="url(#p)"/><path d="M20 26h17M20 30h12" stroke="#8FA3CF" stroke-width="1.800" stroke-linecap="round"/><path d="M9.500 34.300a3.500 3.500 0 0 1 3.500-3.800h38a3.500 3.500 0 0 1 3.500 3.800L53.300 46a4 4 0 0 1-4 3.600H14.700a4 4 0 0 1-4-3.600z" fill="url(#a)"/></g><path d="M14 34h36" stroke="#fff" stroke-opacity=".6" stroke-width="1.200" stroke-linecap="round"/>`),
  presentation: tile(['#FFA66B', '#DE3B24'], `<g filter="url(#s)"><path d="M32 42 23.500 53M32 42l8.500 11" stroke="#5B1409" stroke-width="3" stroke-linecap="round"/><rect x="10" y="14" width="44" height="29" rx="4" fill="url(#p)"/><rect x="8" y="11.500" width="48" height="5" rx="2.500" fill="#5B1409"/></g><rect x="16" y="30" width="5.500" height="8" rx="1.500" fill="#FFB27A"/><rect x="24" y="25" width="5.500" height="13" rx="1.500" fill="#F4693F"/><rect x="32" y="21" width="5.500" height="17" rx="1.500" fill="#C92B17"/><circle cx="46" cy="29" r="5" fill="#F5A524"/><path d="M46 29v-5a5 5 0 0 1 5 5z" fill="#5B1409"/>`),
  sheets: tile(['#63E29B', '#08794C'], `<g filter="url(#s)"><rect x="12" y="12" width="40" height="40" rx="5" fill="url(#p)"/></g><path d="M12 22v-5a5 5 0 0 1 5-5h30a5 5 0 0 1 5 5v5z" fill="#0B6B45"/><path d="M12 32h40M12 42h40M25 22v30M38.500 22v30" stroke="#A9CBBB" stroke-width="1.400"/><rect x="25.700" y="32.700" width="12.100" height="8.600" fill="#F5A524"/><path d="M17 17h9M42 17h5" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-opacity=".85"/><path d="M41.500 27h7M41.500 37h7M41.500 47h7M15.500 27h6M15.500 37h6M15.500 47h6" stroke="#1F9A67" stroke-width="2" stroke-linecap="round"/>`),
  document: tile(['#8AA6FF', '#1D33BC'], `<g filter="url(#s)"><path d="M16 13a4 4 0 0 1 4-4h17l12 12v30a4 4 0 0 1-4 4H20a4 4 0 0 1-4-4z" fill="url(#p)"/><path d="M37 9v8a4 4 0 0 0 4 4h8z" fill="#A9BAF0"/></g><rect x="22" y="26.500" width="17" height="4.600" rx="1.500" fill="#1D33BC"/><path d="M22.500 36.500h20M22.500 47.500h13" stroke="#8C9CCB" stroke-width="2" stroke-linecap="round"/><rect x="21.500" y="39.700" width="22" height="4.600" rx="1.500" fill="#FFC95C"/>`),
  whiteboard: tile(['#FFFFFF', '#CBD6EE'], `<path d="M11 47c6-9 9 4 14-3s7 5 12-1" fill="none" stroke="#2443C9" stroke-width="3" stroke-linecap="round"/><g filter="url(#s)"><g transform="rotate(-8 21 22)"><rect x="11" y="12" width="20" height="20" rx="2.500" fill="url(#a)"/><path d="M15 18h12M15 23h8" stroke="#8A5300" stroke-width="1.800" stroke-linecap="round"/></g><g transform="rotate(7 43 25)"><rect x="33.500" y="15" width="19" height="19" rx="2.500" fill="#FF7FA8"/><path d="M38 21h10M38 26h6" stroke="#86123F" stroke-width="1.800" stroke-linecap="round"/></g><g transform="rotate(38 47 46)"><rect x="43.800" y="33" width="7" height="17" rx="2" fill="#17A99C"/><rect x="43.800" y="37" width="7" height="3" fill="#0B6F67"/><path d="M44.500 50h5.600l-1.400 5h-2.800z" fill="#0B1433"/></g></g>`),
  workforce: tile(['#BE9BFF', '#4E20B8'], `${person(18, 26, 5.200, '#D9C6FF')}${person(46, 26, 5.200, '#D9C6FF')}<g filter="url(#s)">${person(32, 27.500, 7, 'url(#p)')}</g><path d="M32 7c.7 4.200 2.300 5.800 6.500 6.500-4.200.7-5.800 2.300-6.500 6.500-.7-4.200-2.300-5.800-6.500-6.500 4.200-.7 5.800-2.300 6.500-6.500z" fill="#FFC95C"/>`),
  settings: tile(['#8E9AB3', '#2B3243'], `<g filter="url(#s)"><path d="M14 20h36M14 32h36M14 44h36" stroke="#1A2030" stroke-width="6" stroke-linecap="round"/><path d="M14 20h22M14 32h9M14 44h27" stroke="#C6D0E6" stroke-width="6" stroke-linecap="round"/><circle cx="38" cy="20" r="6.300" fill="#5CC8FF"/><circle cx="24" cy="32" r="6.300" fill="#FFC145"/><circle cx="43" cy="44" r="6.300" fill="#63E29B"/></g><g fill="#fff" fill-opacity=".65"><circle cx="36.300" cy="18" r="1.800"/><circle cx="22.300" cy="30" r="1.800"/><circle cx="41.300" cy="42" r="1.800"/></g>`),
  browser: tile(['#5FE6DA', '#07667F'], `<g filter="url(#s)"><rect x="9" y="13" width="46" height="38" rx="5" fill="url(#p)"/></g><path d="M9 22v-4a5 5 0 0 1 5-5h36a5 5 0 0 1 5 5v4z" fill="#064B5E"/><rect x="24" y="15.700" width="26" height="3.800" rx="1.900" fill="#fff" fill-opacity=".85"/><circle cx="14.500" cy="17.600" r="1.700" fill="#FFC95C"/><circle cx="19.300" cy="17.600" r="1.700" fill="#5FE6DA"/><circle cx="32" cy="36.500" r="11" fill="#16A7B0"/><g fill="none" stroke="#fff" stroke-width="1.600"><ellipse cx="32" cy="36.500" rx="4.800" ry="11"/><path d="M21 36.500h22M22.800 31h18.400M22.800 42h18.400"/></g><path d="M40 39l11 4.500-4.800 1.700L44.500 50z" fill="#F5A524" stroke="#fff" stroke-width="1.300" stroke-linejoin="round"/>`),
  music: tile(['#FF8FB8', '#A60F52'], `<g filter="url(#s)"><circle cx="30" cy="34" r="19.500" fill="#1B0B1E"/></g><g fill="none" stroke="#fff" stroke-opacity=".16"><circle cx="30" cy="34" r="16.500"/><circle cx="30" cy="34" r="13.500"/><circle cx="30" cy="34" r="10.500"/></g><path d="M30 34 16 22a18.500 18.500 0 0 1 9-6z" fill="#fff" fill-opacity=".16"/><circle cx="30" cy="34" r="7" fill="url(#a)"/><circle cx="30" cy="34" r="1.700" fill="#1B0B1E"/><g filter="url(#s)"><path d="M51 13v19l-9 8" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><circle cx="51" cy="13" r="4.500" fill="#fff"/></g>`),
  hum: tile(['#FF9ADB', '#6420C9'], `<g filter="url(#s)" stroke="url(#p)" stroke-width="4.600" stroke-linecap="round"><path d="M12 29.500v5M20 24v16M28 16v32.010M36 22v20"/></g><g filter="url(#s)"><path d="M44 42V24l9-3v17" fill="none" stroke="#FFD978" stroke-width="3.400" stroke-linejoin="round" stroke-linecap="round"/><circle cx="41" cy="42.500" r="4" fill="#FFD978"/><circle cx="50" cy="38.500" r="4" fill="#FFD978"/></g>`),
  homeaudio: tile(['#5D6C8C', '#121724'], `<g filter="url(#s)"><rect x="13" y="9" width="27" height="46" rx="6" fill="url(#p)"/></g><circle cx="26.500" cy="20" r="5" fill="#2A3246"/><circle cx="26.500" cy="20" r="2" fill="#8E9AB3"/><circle cx="26.500" cy="39" r="10" fill="#2A3246"/><circle cx="26.500" cy="39" r="6.500" fill="#465271"/><circle cx="26.500" cy="39" r="3" fill="#F5A524"/><g fill="none" stroke="#FFC95C" stroke-width="3" stroke-linecap="round"><path d="M45 26a9 9 0 0 1 0 12"/><path d="M50.500 20.500a17 17 0 0 1 0 23" stroke-opacity=".6"/></g>`),
  studio3d: tile(['#4B52A6', '#10122F'], `<g fill="none" stroke="#9AA8FF" stroke-opacity=".5" stroke-width="1"><path d="M4 44 32 60l28-16M4 36l28 16 28-16M32 28 4 44M60 44 32 28M18 36l28 16M46 36 18 52"/></g><g filter="url(#s)"><path d="M32 9 50 19.400 32 29.800 14 19.400z" fill="#A5F0FF"/><path d="M14 19.400 32 29.800v20.800L14 40.200z" fill="#3E9BFF"/><path d="M50 19.400 32 29.800v20.800l18-10.400z" fill="#1D4FC9"/><path d="m23 24.600 18-10.400" stroke="#F5A524" stroke-width="0"/></g><path d="M41 30.500v9l5-2.900v-9z" fill="#FFC95C"/>`),
  lesson: tile(['#FFE27A', '#EE8E05'], `<g filter="url(#s)"><path d="M32 47c-5-4-12-5-20-4.500V21c8-.5 15 .5 20 4.500z" fill="url(#p)"/><path d="M32 47c5-4 12-5 20-4.500V21c-8-.5-15 .5-20 4.500z" fill="#fff"/><path d="M12 42.500V46c8-.5 15 .5 20 4.500 5-4 12-5 20-4.500v-3.500c-8-.5-15 .5-20 4.500-5-4-12-5-20-4.500z" fill="#8A4B00"/></g><path d="M16.500 27c4 0 7.500.6 11 2.200M16.500 32c4 0 7.500.6 11 2.200" stroke="#D9A45B" stroke-width="1.800" stroke-linecap="round" fill="none"/><circle cx="42" cy="32" r="6.500" fill="#112672"/><path d="M40.200 28.800v6.400l5-3.200z" fill="#fff"/><path d="M32 7.500c.6 3.700 2 5.100 5.700 5.700-3.700.6-5.100 2-5.700 5.700-.6-3.700-2-5.100-5.700-5.700 3.700-.6 5.100-2 5.700-5.700z" fill="#fff"/>`),
  narration: tile(['#FF9583', '#A81240'], `<g filter="url(#s)"><rect x="8" y="17" width="38" height="30" rx="5" fill="#2A0B1C"/></g><g fill="#fff" fill-opacity=".8"><rect x="11" y="20" width="3.600" height="3.600" rx="1"/><rect x="11" y="27" width="3.600" height="3.600" rx="1"/><rect x="11" y="34" width="3.600" height="3.600" rx="1"/><rect x="11" y="41" width="3.600" height="3.600" rx="1"/></g><path d="M22.500 26v12l10-6z" fill="#FFC95C"/><g filter="url(#s)"><rect x="40" y="19" width="12" height="20" rx="6" fill="url(#p)"/><path d="M36.500 34a9.500 9.500 0 0 0 19 0M46 43.500V50M41 50.500h10" fill="none" stroke="#fff" stroke-width="2.800" stroke-linecap="round"/></g><path d="M43.500 25h5M43.500 29h5" stroke="#A9B4D0" stroke-width="1.600" stroke-linecap="round"/>`),
  temps: tile(['#3D4977', '#090C1B'], `<g fill="none" stroke-width="6.500" stroke-linecap="round"><path d="M14.200 43.500A20 20 0 0 1 15.600 24" stroke="#3FD8B0"/><path d="M20.500 18.300a20 20 0 0 1 20.300-1.300" stroke="#FFC145"/><path d="M46.300 21.200a20 20 0 0 1 3.500 22.300" stroke="#FF5C5C"/></g><g filter="url(#s)"><path d="M29.500 36.500 43 24.500 34.200 40z" fill="#fff" stroke="#fff" stroke-width="1.500" stroke-linejoin="round"/><circle cx="32" cy="38" r="4.600" fill="#fff"/></g><circle cx="32" cy="38" r="1.800" fill="#090C1B"/><path d="M26 51h12" stroke="#fff" stroke-opacity=".7" stroke-width="3" stroke-linecap="round"/>`),
  instagram: tile(['#FFC163', '#E2397C', '#5A25C4'], `<g filter="url(#s)"><g transform="rotate(-7 30 31)"><rect x="12" y="11" width="35" height="40" rx="3.500" fill="url(#p)"/><rect x="15.500" y="14.500" width="28" height="25" rx="2" fill="#8AD4FF"/><circle cx="36" cy="21" r="3.600" fill="#FFD978"/><path d="M15.500 37.500 25 26l7 8 4-4 7.500 7.500a2 2 0 0 1-2 2h-24a2 2 0 0 1-2-2z" fill="#2443C9"/></g><path d="M46 53.500c-6-4.200-9.500-7.500-9.500-11.300a5 5 0 0 1 9.500-2.200 5 5 0 0 1 9.500 2.200c0 3.800-3.500 7.100-9.500 11.300z" fill="#FF3F6C" stroke="#fff" stroke-width="2"/></g>`),
  mail: tile(['#7FD0FF', '#2450C8'], `<g filter="url(#s)"><rect x="10" y="17" width="44" height="31" rx="5" fill="url(#p)"/></g><path d="M12.500 45.500 27 32.500M51.500 45.500 37 32.500" stroke="#A9B8DE" stroke-width="2" stroke-linecap="round"/><path d="M11 20.500a5 5 0 0 1 4-3.500h34a5 5 0 0 1 4 3.500L35.500 35a5.500 5.500 0 0 1-7 0z" fill="#fff" stroke="#A9B8DE" stroke-width="1.600" stroke-linejoin="round"/><circle cx="49" cy="18" r="6.500" fill="url(#a)"/>`),
  code: tile(['#7C8CFF', '#231B6E'], `<g filter="url(#s)"><rect x="9" y="13" width="46" height="38" rx="5" fill="#15123F"/></g><path d="M9 21v-3a5 5 0 0 1 5-5h36a5 5 0 0 1 5 5v3z" fill="url(#p)"/><circle cx="14.500" cy="17" r="1.600" fill="#F5A524"/><circle cx="19.300" cy="17" r="1.600" fill="#8C9CCB"/><g fill="none" stroke-width="3.600" stroke-linecap="round" stroke-linejoin="round"><path d="m23.500 29-7.500 7 7.500 7M40.500 29l7.500 7-7.500 7" stroke="#fff"/><path d="m34.500 27.500-5 17" stroke="#FFC95C"/></g>`),
  phone: tile(['#9BE870', '#12795A'], `<g filter="url(#s)"><rect x="19" y="8" width="26" height="48" rx="6" fill="#10283A"/></g><rect x="21.500" y="13" width="21" height="36.500" rx="2" fill="url(#p)"/><path d="M29.500 10.500h5M28.500 52.800h7" stroke="#6E8A9C" stroke-width="1.600" stroke-linecap="round"/><g><rect x="24.500" y="17" width="6.500" height="6.500" rx="1.800" fill="#1B5FDC"/><rect x="33" y="17" width="6.500" height="6.500" rx="1.800" fill="#F5A524"/><rect x="24.500" y="25.500" width="6.500" height="6.500" rx="1.800" fill="#E2397C"/><rect x="33" y="25.500" width="6.500" height="6.500" rx="1.800" fill="#16784F"/></g><path d="M25.500 44.500h13" stroke="#8FA3CF" stroke-width="2.400" stroke-linecap="round"/>`),
  download: tile(['#5FE0C8', '#0B5C8A'], `<g filter="url(#s)"><path d="M13 37v9a5 5 0 0 0 5 5h28a5 5 0 0 0 5-5v-9" fill="none" stroke="url(#p)" stroke-width="5.500" stroke-linecap="round" stroke-linejoin="round"/></g><g filter="url(#s)"><path d="M28 13.500a2.500 2.500 0 0 1 2.500-2.500h3a2.500 2.500 0 0 1 2.500 2.500V26h5.500a2 2 0 0 1 1.500 3.300l-9.500 10.500a2 2 0 0 1-3 0L21 29.300a2 2 0 0 1 1.500-3.300H28z" fill="url(#a)"/></g>`),
};
// Kriya is still drawing the app's own icon: neutral, as in newapp/glyphs.js.
ART.making = tile(['#B4BED3', '#66728E'], '<rect x="14" y="14" width="36" height="36" rx="10" fill="none" stroke="#fff" stroke-opacity=".75" stroke-width="3" stroke-dasharray="6.500 5" stroke-linecap="round"/><path d="M32 20.500c1.200 7.200 4.300 10.300 11.500 11.500-7.200 1.200-10.300 4.300-11.500 11.500-1.200-7.200-4.300-10.300-11.500-11.500 7.200-1.200 10.300-4.300 11.500-11.500z" fill="url(#p)"/>');
// Icons a person can pick for a new app: six shapes, six colours.
export const NEW_COL = { sea: ['#6CCBFF', '#1B5FDC'], leaf: ['#8BE58B', '#157A4A'], sun: ['#FFE27A', '#EE8E05'], rose: ['#FF9DB8', '#B8174F'], plum: ['#C6A3FF', '#4E20B8'], slate: ['#8E9AB3', '#2B3243'] };
export const NEW_GLYPH = {
  box: '<path d="M32 13 50 22v20L32 51 14 42V22z" fill="url(#p)"/><path d="M14 22l18 9 18-9-18-9z" fill="#fff"/><path d="M32 31v20l18-9V22z" fill="#B9C5E2"/><path d="m23 17.500 18 9v7l4.500-2.300v-7L27.500 15.200z" fill="#F5A524"/>',
  check: '<rect x="13" y="13" width="38" height="38" rx="9" fill="url(#p)"/><path d="m22.500 32.500 7 7L42.500 25" fill="none" stroke="#16784F" stroke-width="5.500" stroke-linecap="round" stroke-linejoin="round"/>',
  leaf: '<path d="M14 46C10 24 26 13 51 14c1 25-11 38-30 34z" fill="url(#p)"/><path d="M15 51c5-13 13-20 24-26" fill="none" stroke="#16784F" stroke-width="3.500" stroke-linecap="round"/>',
  star: '<path d="m32 11 6.200 13.300 14.600 1.800-10.800 10 2.800 14.400L32 43.400l-12.800 7.100L22 36.100l-10.800-10 14.600-1.800z" fill="url(#a)" stroke="#fff" stroke-width="2.500" stroke-linejoin="round"/>',
  pin: '<path d="M32 54C22 43 16 36 16 27a16 16 0 0 1 32 0c0 9-6 16-16 27z" fill="url(#p)"/><circle cx="32" cy="27" r="7" fill="#E2397C"/>',
  bell: '<path d="M32 11a14 14 0 0 1 14 14c0 11 5 14 5 17H13c0-3 5-6 5-17a14 14 0 0 1 14-14z" fill="url(#p)"/><path d="M26 46a6 6 0 0 0 12 0z" fill="#F5A524"/>',
};
const newIcon = (g, c) => tile(NEW_COL[c], `<g filter="url(#s)">${NEW_GLYPH[g]}</g>`);
const letterIcon = (letter, c) => tile(NEW_COL[c], `<g filter="url(#s)"><text x="32" y="44" text-anchor="middle" font-family="system-ui, sans-serif" font-weight="700" font-size="34" fill="#fff">${letter}</text></g>`);

// The names that app.json files used before these.
const ALSO = { sheet: 'sheets', slides: 'presentation', doc: 'document', board: 'whiteboard', canvas: 'whiteboard', 'panel-top': 'whiteboard', workers: 'workforce', terminal: 'workforce' };
const COLOURS = Object.keys(NEW_COL);
const colour = (c) => (Object.hasOwn(NEW_COL, c) ? c : 'sea');
const made = new Map(); // name → address, of those drawn on demand

/** An app picture's address (data:), by its name. */
export function iconSrc(name) {
  const n = String(name ?? '');
  if (n.startsWith('data:') && /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(n)) return n;
  const own = Object.hasOwn(ALSO, n) ? ALSO[n] : n;
  if (Object.hasOwn(ART, own)) return ART[own];
  if (!made.has(n)) {
    const [kind, a = '', c = ''] = n.split(':');
    // Only a letter or a number gets into the drawing.
    const letter = (kind === 'app' && a ? a : n).match(/[\p{L}\p{N}]/u)?.[0].toUpperCase() ?? 'A';
    made.set(n, kind === 'new' && Object.hasOwn(NEW_GLYPH, a) ? newIcon(a, colour(c)) : letterIcon(letter, colour(c)));
  }
  return made.get(n);
}
export const iconHtml = (name) => `<img class="app-ic" src="${iconSrc(name)}" alt="" draggable="false">`;
/** The same, as an element. */
export function appIcon(name) {
  const tpl = document.createElement('template');
  tpl.innerHTML = iconHtml(name);
  return tpl.content.firstChild;
}

// An installed tool gets its picture by what it is called; any other its first letter, always in the same colour.
const TOOLS = [[/browser/, 'browser'], [/\bhum\b/, 'hum'], [/music/, 'music'], [/home ?audio|speaker/, 'homeaudio'], [/\b3d\b/, 'studio3d'], [/lesson|course/, 'lesson'], [/narration/, 'narration'], [/temperature|\btemps?\b/, 'temps'], [/instagram/, 'instagram'], [/\b(gmail|e ?mail|mail)\b/, 'mail'], [/\bvs ?code\b/, 'code'], [/\bandroid\b/, 'phone'], [/\bdownload(er|s)?\b/, 'download']];
export function toolIcon(slug, name) {
  const words = `${slug} ${name ?? ''}`.toLowerCase().replaceAll('-', ' ');
  const hit = TOOLS.find(([re]) => re.test(words));
  if (hit) return hit[1];
  let sum = 7;
  for (const ch of String(slug)) sum = (sum * 31 + ch.codePointAt(0)) >>> 0;
  return `app:${String(name || slug).match(/[\p{L}\p{N}]/u)?.[0] ?? 'A'}:${COLOURS[sum % COLOURS.length]}`;
}

// ================= Small line icons the panel's own set doesn't have =================
const LINE = {
  minus: '<path d="M5 12h14"/>',
  move: '<path d="M12 2v20"/><path d="m15 19-3 3-3-3"/><path d="m19 9 3 3-3 3"/><path d="M2 12h20"/><path d="m5 9-3 3 3 3"/><path d="m9 5 3-3 3 3"/>',
  play: '<path d="M6 4.5v15l13-7.5z"/>', pause: '<path d="M8 5v14M16 5v14"/>',
  next: '<path d="M5 4.5v15l10-7.5zM19 5v14"/>', prev: '<path d="M19 4.5v15L9 12zM5 5v14"/>',
  image: '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
  tidy: '<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><path d="M14 6h6M14 9h4M14 16h6M14 19h4"/>',
  'nav-back': '<path d="m15 18-6-6 6-6"/>', 'nav-home': '<circle cx="12" cy="12" r="7"/>', 'nav-recents': '<rect x="5.5" y="5.5" width="13" height="13" rx="3"/>', level: '<path d="M3 12h6M15 12h6"/><circle cx="12" cy="12" r="3"/>',
  desktop: '<rect width="20" height="14" x="2" y="3" rx="2"/><path d="M8 21h8M12 17v4"/>',
};
export const glyph = (name) => (Object.hasOwn(LINE, name) ? `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${LINE[name]}</svg>` : icon(name).outerHTML);
