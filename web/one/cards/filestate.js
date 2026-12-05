// SEC1: whether Kriya's own files (state.json, .one, the browser profile) are protected from the agent user by file
// permissions, as the entrypoint probed it (server/jail.ts fileProtection). Pure: the Command jail card shows it.
export function filesState(f) {
  if (!f || f.state === 'unknown') return null;
  if (f.state === 'on') {
    return { state: 'on', label: 'File protection: on', tone: 'ok', line: f.volumes ? 'Kriya’s state, its own settings and the browser profile are on Docker volumes, which this Docker protects: the assistant’s user can’t read them.' : 'The assistant’s user can’t read Kriya’s state, its own settings or the browser profile.' };
  }
  const where = f.open?.length ? ` (${f.open.join(', ')})` : '';
  return {
    state: 'off',
    label: 'File protection: off',
    tone: 'down',
    line: `This Docker’s file sharing doesn’t enforce file permissions${where}: only the command jail keeps the assistant’s commands from Kriya’s state, its sign-ins and the browser profile. Run kriya-one update to move them to Docker volumes.`,
  };
}
