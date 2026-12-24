// Names to hide as tags ([Person A]), the same way in the Meeting Coach window (what was said) and on the server (what
// Kriya adds: server/coachhide.ts). Whole words, any case, the longest name first, also with the endings below: "Ramesh's",
// "Rameshji", "रामने", "ರವಿಗೆ". Another word that only starts the same ("Priyanka", "रामायण") stays. An ending not in the list,
// or a name whose last letters change before it, is not found: the window says so.
const ENDINGS = [
  [/[a-z]$/i, "['’]?s|ji|bhai|ben"],
  // Hindi, Marathi
  [/[\u0900-\u097f]$/u, 'ने|को|का|की|के|से|में|पर|जी|भाई|बेन|ला|ना|चा|ची|चे|च्या|चं|शी|हून|कडे|कडून|साठी|मध्ये|सोबत|बद्दल|नी|नं|राव|साहब|साहेब'],
  [/[\u0980-\u09ff]$/u, 'কে|র|এর|ের|রা|দের|তে|দা|দি|বাবু'],
  [/[\u0a00-\u0a7f]$/u, 'ਨੇ|ਨੂੰ|ਦਾ|ਦੀ|ਦੇ|ਤੋਂ|ਜੀ'],
  [/[\u0a80-\u0aff]$/u, 'ને|નો|ની|નું|ના|નાં|માં|થી|એ|ભાઈ|બેન|જી'],
  [/[\u0b00-\u0b7f]$/u, 'କୁ|ର|ଙ୍କୁ|ଙ୍କ|ଙ୍କର|ରେ'],
  [/[\u0b80-\u0bff]$/u, 'க்கு|ுக்கு|ை|யை|வை|ின்|யின்|வின்|ிடம்|யிடம்|விடம்|ுடன்|யுடன்|வுடன்|ால்|யால்|வால்|ோடு|யோடு'],
  [/[\u0c00-\u0c7f]$/u, 'కి|కు|ని|ను|తో|లో|గారు|గారి|గారికి|గారిని'],
  [/[\u0c80-\u0cff]$/u, 'ಗೆ|ಯ|ಯನ್ನು|ಯಿಂದ|ಯಲ್ಲಿ|ಯೊಂದಿಗೆ|ಯವರು|ಯವರ|ಯವರಿಗೆ|ನ|ನನ್ನು|ನಿಗೆ|ನಿಂದ|ನಲ್ಲಿ|ನೊಂದಿಗೆ|ನವರು|ವನ್ನು|ವಿಗೆ|ಗಾಗಿ|ಜೊತೆ'],
  [/[\u0d00-\u0d7f]$/u, 'ക്ക്|ന്|യുടെ|ന്റെ|യെ|നെ|യോട്|നോട്|യും'],
];
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Joiners inside Indian (and Persian) words: a file may have them where the user typed none, and the other way round.
const JOIN = '[\\u200c\\u200d]*';
const WORD = '\\p{L}\\p{M}\\p{N}';
const key = (s) => s.normalize('NFC').replace(/[\u200c\u200d]/g, '').replace(/\s+/g, ' ').toLowerCase();

/** list: [{ name, tag }] → (text) => the text with every listed name as its tag. A tag already there stays. */
export function hideNames(list) {
  if (!list.length) return (t) => String(t ?? '');
  const tagFor = new Map();
  for (const h of list) if (!tagFor.has(key(h.name))) tagFor.set(key(h.name), h.tag);
  const names = [...list].sort((a, b) => b.name.length - a.name.length).map(({ name }) => {
    const n = name.normalize('NFC');
    const end = ENDINGS.find(([script]) => script.test(n))?.[1];
    return `${n.split(' ').map((w) => [...w].map(esc).join(JOIN)).join('\\s+')}(?=${end ? `(?:${JOIN}(?:${end}))?` : ''}(?![${WORD}]))`;
  });
  const tags = [...new Set(list.map((h) => esc(h.tag)))];
  // One pass, tags first: a name such as "Person" never eats into a tag, and a tag put in is never read again.
  const re = new RegExp(`(${tags.join('|')})|(?<![${WORD}])(?:${names.join('|')})`, 'giu');
  return (t) => String(t ?? '').normalize('NFC').replace(re, (m, tag) => (tag ? m : tagFor.get(key(m)) ?? '[Name]'));
}
