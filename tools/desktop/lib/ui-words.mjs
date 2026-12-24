// The words of ordinary English buttons and menus. ad-guard.mjs knows "Send", "Pay", "Delete" in English only: a label
// it can't read (another language, a name) might be one of those, so the user is asked first. Left out on purpose, so
// that they ask too: words that act on others or can't be taken back and that guard.mjs has no rule for (accept, book,
// broadcast, call, commit, deploy, invite, launch, merge, push, sign, unsubscribe, vote, withdraw …).
const WORDS = new Set(`
about above access account action actions active activity add added address adjust advanced after again alert alerts align all allow
already also alternate always and android angle animation another any app appearance append apple application applications apply apps archive
are area arrange arrow article articles artist ascending ask assign attach attached attachment attachments audio author auto autocomplete autosave
automatic automatically available avatar back background backup backward backwards bar bars battery before beginning below best bigger black block
blue bluetooth blur bold bookmark bookmarks border bottom box brief bright brightness bring browse browser brush bug bullet bulleted bundle button buttons bytes
calculate calculator calendar camera can cancel caps caption capture card cards case category cell cells center centre change changed changes channel
channels chapter character characters chart check checked choose chosen circle city class clean clear click clip clipboard clock clone close
closed cloud code codes collapse collapsed collection color colors colour colours column columns command commands compact company compare complete completed component
compose compress computer condition configure confirm connect connected connection console contact contacts contains content contents continue contrast control
controls conversation conversations convert copied copy corner correct count country cover create created credits crop current cursor custom customize
customise cut daily dark dashboard data database date dates day days debug decimal decrease default defaults definition demo department descending description
design desktop detach detail details developer device devices diagram dialog dictionary did different digit directory disable disabled disconnect disk dismiss
display distance distribute dock document documents does done double down download downloads draft drafts drag draw drawing drive drop due duplicate duration
each earlier early edge edit edited editing editor effect effects eight ellipse email emails emoji empty enable enabled encoding end ends engine english enter
entire entry equal equals error errors event events every everyone everything exact example examples execute existing exit expand expanded experience experiment explore
explorer export exported expression extension extensions extra eyedropper face factor failed family faq fast favorite favorites favourite favourites feature features
feed feedback female field fields figure file filename files fill filter filters final find finish finished first fit five fix flag flat flip float focus
folder folders following font fonts footer footnote for form forms formatting formula formulas forward found four fraction frame free frequency friday from front full fullscreen
function functions further gallery game games general generate get getting github give global goal going good graph graphics gray great green grey grid group
groups guide guides half hand handle has have header heading headings hear height hello help her here hidden hide high higher highest highlight him his history
home horizontal host hour hours how html icon icons identity idea ideas ignore image images import important imported inbox include increase indent index info information initial
input insert inside inspect inspector instead integer internal internet into invalid invert issue issues italic item items its january february march april may june july august
september october november december join justify just keep key keyboard keys kind know label labels landscape language languages large larger largest last later latest layer layers
layout learn least left legal length less letter letters level levels library license light limit line lines link linked links linux list lists live load loading local location lock
locked log login logs long look loop lost low lower lowest machine magnify mail main make male manage manager manual many map maps margin margins mark marked markdown master match
matches math matrix maximize maximise maximum maybe mean media medium meeting meetings member members memory menu menus message messages meta method microphone middle minimal minimize
minimise minimum minor minus minute minutes mirror missing mobile mode model models modified modify module monday monitor month monthly months more most mouse move movie multiple
music must mute muted name names national native navigate navigation nearest need needs network never new newest news next nine nobody node none normal not note notebook notes nothing notice
notification notifications now number numbered numbers object objects off office offline offset often okay old older oldest once one online only opacity open opened opening opens operation
option optional options orange order orientation original other others our out outline output outside over overlay overview own owner page pages paint pair palette pane panel panels
paper paragraph parameter parameters parent part partial password paste path pattern pause paused pen pencil people per percent percentage performance period permission permissions person
personal phone photo photos picture pictures pin pink pinned pixel pixels place plain plan plans platform play player playing playlist please plugin plugins plus point pointer
points policy popular portrait position power practice preferences prefix preset presets press preview previous primary print printer privacy private problem problems process product products
profile profiles program progress project projects prompt properties property protect public purple quality quantity query question questions queue quick quiet quit radius random range rate
ratio raw read reader reading ready real reason recent recently recipient record recording records rectangle recurring red redo reduce reference references refresh region regular related
release releases reload remember reminder reminders remote rename repeat report reports repository request requests required resize resolution resolve resource resources restart restore result results resume retry
return review reviews right rotate rotation round row rows ruler rulers rule rules run running safe same sample saturday save saved saving say scale scan schedule scheduled science screen screenshot
script scripts scroll search second seconds section sections security see select selected selection sentence separator series server servers service services session sessions set
setting settings setup seven shadow shape shapes sheet sheets shift short shortcut shortcuts show showing shuffle side sidebar silent similar simple since single site six size sizes skip sleep slide slides slideshow
slow small smaller smart snap snooze software solid some sort sorted sound sounds source space spacing speaker special speech speed spell spelling split square stack standard star starred start started state
statistics status stay step steps still stop storage store storing story strikethrough string strong structure style styles subject subtitle subtitles subscript success suggested suggestion suggestions
sum summary sunday superscript support switch symbol symbols sync system tab table tables tabs tag tags take talk target task tasks team technical template templates ten terminal terms test testing tests text than that the
their them theme themes then there these they thick thin thing things third this those three through thumbnail thursday tile time timeline timer times tip tips title titles today
together toggle tomorrow tool toolbar tools tooltip top topic topics total touch tour track tracks transform transition translate translation transparent trash tree trending trim try
tuesday turn tutorial tutorials two type types unavailable uncheck underline undo ungroup unit units unknown unlock unmute unpin unread unselect until unused update updated updates upload upper url usage use used
user username users using utilities valid value values variable vertical version versions very video videos view viewer views visible visit visual voice volume wait want warning warnings was watch weather web website
wednesday week weekly weeks welcome what when where which white who why wide widget widgets width wiki will window windows wireless with without word words work working workspace wrap write writing wrong year
years yellow yes yesterday you your zero zoom
`.split(/\s+/).filter(Boolean));

const known = (w) => WORDS.has(w) || (w.endsWith("'s") && WORDS.has(w.slice(0, -2)));

/** Can Kriya read this label? true: English words, or none at all (a number, a sign, one or two letters). */
export function readable(label) {
  const words = String(label ?? '').normalize('NFC').toLowerCase().replace(/’/g, "'").match(/[\p{L}\p{M}][\p{L}\p{M}']*/gu) ?? [];
  if (words.some((w) => /[^a-z']/.test(w))) return false;
  const long = words.filter((w) => w.length > 2);
  return !long.length || long.filter(known).length * 2 > long.length;
}
/** Does it have a word at all? */
export const worded = (label) => /[\p{L}\p{M}]{3}|[^\p{ASCII}\p{P}\p{S}\p{Z}\p{N}]/u.test(String(label ?? ''));
