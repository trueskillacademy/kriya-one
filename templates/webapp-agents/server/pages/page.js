// The page where a person lets an agent in, and the one where they take it back. Signed in with the app's own Google
// sign-in; whoever is signed in to the app already is signed in here.
(() => {
  const data = JSON.parse(document.getElementById('data').textContent);
  const $ = (id) => document.getElementById(id);
  const auth = firebase.initializeApp(data.config).auth();
  if (data.emulator) auth.useEmulator(`http://${data.emulator}`, { disableWarnings: true });
  const say = (t) => void ($('err').textContent = t);
  const post = async (path, body) => {
    const t = await auth.currentUser?.getIdToken();
    const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', ...(t ? { authorization: `Bearer ${t}` } : {}) }, body: JSON.stringify(body) });
    const b = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(b.error || 'That did not work. Try again.');
    return b;
  };
  const busy = (b, f) => async () => {
    say('');
    b.disabled = true;
    try {
      await f();
    } catch (e) {
      say(e.code === 'auth/popup-closed-by-user' ? '' : e.code === 'auth/popup-blocked' ? 'Your browser blocked the sign-in window. Allow it and try again.' : e.code ? 'The sign-in did not work. Try again.' : e.message);
    }
    b.disabled = false;
  };
  const signIn = () => {
    const p = new firebase.auth.GoogleAuthProvider();
    p.setCustomParameters({ prompt: 'select_account' });
    return auth.signInWithPopup(p);
  };
  $('in').onclick = busy($('in'), signIn);

  const who = (u) => {
    $('who').textContent = u ? `Signed in as ${u.email || u.displayName || 'you'}. ` : 'Sign in to go on.';
    if (!u) return;
    const other = Object.assign(document.createElement('button'), { type: 'button', className: 'link', textContent: 'Not you?' });
    other.onclick = busy(other, signIn);
    $('who').append(other);
  };

  if (data.ask) {
    const decide = (allow) => async () => location.assign((await post('/oauth/decide', { ask: data.ask, allow, write: !!$('write')?.checked })).go);
    $('no').onclick = busy($('no'), decide(false));
    $('yes').onclick = busy($('yes'), decide(true));
    auth.onAuthStateChanged((u) => {
      who(u);
      document.querySelector('fieldset').disabled = false;
      $('in').hidden = !!u;
      $('yes').hidden = !u;
    });
    return;
  }
  const day = (ms) => new Date(ms).toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' });
  async function list() {
    const { all } = await post('/oauth/list', {});
    $('list').replaceChildren(...all.map((a) => {
      const li = document.createElement('li');
      const text = document.createElement('div');
      text.append(Object.assign(document.createElement('b'), { textContent: a.name }), Object.assign(document.createElement('span'), { textContent: `${a.client} · may ${a.scopes.includes('write') ? 'see and change' : 'see'} · since ${day(a.at)}` }));
      const b = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Take back' });
      b.setAttribute('aria-label', `Take back access from ${a.name}`);
      b.onclick = busy(b, async () => (await post('/oauth/remove', { id: a.id }), await list()));
      li.append(text, b);
      return li;
    }));
    if (!all.length) $('list').append(Object.assign(document.createElement('li'), { textContent: 'Nothing. No agent can use this app for you.' }));
  }
  auth.onAuthStateChanged((u) => {
    who(u);
    $('in').hidden = !!u;
    $('list').replaceChildren();
    if (u) list().catch((e) => say(e.message));
  });
})();
