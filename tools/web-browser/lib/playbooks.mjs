// Site playbooks (the agent's playbook_hint verb): browser_open's one-line result names the playbooks for the site it
// landed on, so the agent reads them before working the site out again. Never slows or fails an open: it waits 2.5 s at
// most, and any error is no hint.

/** "\nplaybooks: Download Form 26AS (company, pb_…), …; read one first (playbook_get)", or '' (none, or not in upa). */
export async function playbookNote(upa, url, timeoutMs = 2500) {
  if (!/^https?:\/\//i.test(String(url))) return '';
  let timer;
  try {
    const r = await Promise.race([upa('playbook_hint', { url }), new Promise((res) => (timer = setTimeout(() => res(null), timeoutMs)))]);
    return r?.line ? `\n${r.line}` : '';
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}
