// NETOPEN (0.4.17): commands (the assistant's, the workers', canvas apps', the developer terminal's) reach any website over
// HTTP(S) and any port, through kriya-jail's proxy (jail/proxy.go), which keeps logging every connection and still refuses
// the cloud metadata addresses, link-local addresses, loopback that is not the session's own (JAIL4) and Kriya's own ports.
// This file used to keep the allow-list (JAIL-NET, 0.4.14: the saved services and "Extra hosts commands may reach",
// written to state/jail-net.json); all of that is gone. It only feeds the Command jail card.

export function view() {
  return {
    open: true,
    message: 'Commands can reach any website.',
    full: process.env.KRIYA_JAIL_NET === 'full',
    refused: 'Not reachable: cloud metadata services, link-local addresses and Kriya’s own ports.',
  };
}
