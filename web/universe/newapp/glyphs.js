// The pictures of "Add New App": the icons a person can pick (six shapes, six colours) and the three cards' drawings.
// Drawn for Kriya, nothing is loaded.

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

export const COLOURS = { sea: ['#6CCBFF', '#1B5FDC'], leaf: ['#8BE58B', '#157A4A'], sun: ['#FFE27A', '#EE8E05'], rose: ['#FF9DB8', '#B8174F'], plum: ['#C6A3FF', '#4E20B8'], slate: ['#8E9AB3', '#2B3243'] };
export const GLYPHS = {
  box: '<path d="M32 13 50 22v20L32 51 14 42V22z" fill="url(#p)"/><path d="M14 22l18 9 18-9-18-9z" fill="#fff"/><path d="M32 31v20l18-9V22z" fill="#B9C5E2"/><path d="m23 17.500 18 9v7l4.500-2.300v-7L27.500 15.200z" fill="#F5A524"/>',
  check: '<rect x="13" y="13" width="38" height="38" rx="9" fill="url(#p)"/><path d="m22.500 32.500 7 7L42.500 25" fill="none" stroke="#16784F" stroke-width="5.500" stroke-linecap="round" stroke-linejoin="round"/>',
  leaf: '<path d="M14 46C10 24 26 13 51 14c1 25-11 38-30 34z" fill="url(#p)"/><path d="M15 51c5-13 13-20 24-26" fill="none" stroke="#16784F" stroke-width="3.500" stroke-linecap="round"/>',
  star: '<path d="m32 11 6.200 13.300 14.600 1.800-10.800 10 2.800 14.400L32 43.400l-12.800 7.100L22 36.100l-10.800-10 14.600-1.800z" fill="url(#a)" stroke="#fff" stroke-width="2.500" stroke-linejoin="round"/>',
  pin: '<path d="M32 54C22 43 16 36 16 27a16 16 0 0 1 32 0c0 9-6 16-16 27z" fill="url(#p)"/><circle cx="32" cy="27" r="7" fill="#E2397C"/>',
  bell: '<path d="M32 11a14 14 0 0 1 14 14c0 11 5 14 5 17H13c0-3 5-6 5-17a14 14 0 0 1 14-14z" fill="url(#p)"/><path d="M26 46a6 6 0 0 0 12 0z" fill="#F5A524"/>',
};
/** The icon as an address for an <img>. */
export const appIcon = (glyph, colour) => tile(COLOURS[colour] ?? COLOURS.sea, `<g filter="url(#s)">${GLYPHS[glyph] ?? GLYPHS.box}</g>`);

/** Until Kriya has drawn the app's own icon. */
export const waitingIcon = tile(['#B4BED3', '#66728E'], '<rect x="14" y="14" width="36" height="36" rx="10" fill="none" stroke="#fff" stroke-opacity=".75" stroke-width="3" stroke-dasharray="6.500 5" stroke-linecap="round"/><path d="M32 20.500c1.200 7.200 4.300 10.300 11.500 11.500-7.200 1.200-10.300 4.300-11.500 11.500-1.200-7.200-4.300-10.300-11.500-11.500 7.200-1.200 10.300-4.300 11.500-11.500z" fill="url(#p)"/>');

/** The same as a PNG, for a program of its own. */
export async function appIconPng(glyph, colour, size = 512) {
  const img = new Image();
  img.src = appIcon(glyph, colour);
  await img.decode();
  const c = Object.assign(document.createElement('canvas'), { width: size, height: size });
  c.getContext('2d').drawImage(img, 0, 0, size, size);
  return c.toDataURL('image/png');
}

export const PICTURES = {
  desk: '<svg viewBox="0 0 280 164" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><defs><linearGradient id="k1" x2="1" y2="1"><stop stop-color="#5A86F2"/><stop offset="1" stop-color="#112672"/></linearGradient></defs><rect width="280" height="164" fill="url(#k1)"/><rect x="46" y="26" width="188" height="118" rx="10" fill="#fff"/><path d="M46 46V36a10 10 0 0 1 10-10h168a10 10 0 0 1 10 10v10z" fill="#0D1C54"/><circle cx="59" cy="36" r="3.500" fill="#F5A524"/><rect x="60" y="60" width="50" height="70" rx="6" fill="#E1E6F9"/><rect x="122" y="60" width="98" height="12" rx="4" fill="#4868DA"/><rect x="122" y="80" width="98" height="8" rx="4" fill="#C9D3F3"/><rect x="122" y="95" width="70" height="8" rx="4" fill="#C9D3F3"/><rect x="122" y="112" width="44" height="18" rx="6" fill="#F5A524"/></svg>',
  web: '<svg viewBox="0 0 280 164" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><defs><linearGradient id="k2" x2="1" y2="1"><stop stop-color="#5FE6DA"/><stop offset="1" stop-color="#07667F"/></linearGradient></defs><rect width="280" height="164" fill="url(#k2)"/><circle cx="140" cy="84" r="56" fill="#fff"/><g fill="none" stroke="#16A7B0" stroke-width="4"><circle cx="140" cy="84" r="46"/><ellipse cx="140" cy="84" rx="20" ry="46"/><path d="M94 84h92M101 60h78M101 108h78"/></g><g fill="#F5A524" stroke="#fff" stroke-width="3"><circle cx="66" cy="44" r="11"/><circle cx="222" cy="58" r="11"/><circle cx="208" cy="130" r="11"/><circle cx="58" cy="118" r="11"/></g></svg>',
  native: '<svg viewBox="0 0 280 164" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><defs><linearGradient id="k3" x2="1" y2="1"><stop stop-color="#C6A3FF"/><stop offset="1" stop-color="#4E20B8"/></linearGradient></defs><rect width="280" height="164" fill="url(#k3)"/><g transform="translate(27)"><rect x="40" y="34" width="146" height="92" rx="9" fill="#1B1147"/><rect x="47" y="41" width="132" height="78" rx="4" fill="#fff"/><path d="M22 128h182l-10 11H32z" fill="#E9E2FF"/><rect x="58" y="54" width="50" height="50" rx="12" fill="#F5A524"/><rect x="118" y="58" width="48" height="9" rx="4" fill="#B79BF0"/><rect x="118" y="75" width="36" height="9" rx="4" fill="#DCCFFB"/></g></svg>',
};
