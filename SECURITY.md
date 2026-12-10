# Security policy

Kriya One drives AI coding agents on your machine, holds their sign-ins and your vault, and can act on your computers
and phone. We take reports about its security seriously.

## Reporting a vulnerability

Please **do not open a public issue** for a security problem. Report it privately through **GitHub's private
vulnerability reporting**: on the repository, open **Security → Report a vulnerability**
(`https://github.com/trueskillacademy/kriya-one/security/advisories/new`). Please include:

- what the problem is and what an attacker could do with it;
- the steps to reproduce it (a proof of concept if you have one), and the version or commit;
- whether it is already public, and how you would like to be credited.

We will confirm receipt within 5 working days, keep you informed while we fix it, and credit you in the release notes
unless you prefer otherwise. Please give us a reasonable time (90 days by default) to release a fix before you
disclose it.

## Scope

In scope: this repository's code (the server, the panel, Kriya Host, the installers and the Dockerfiles), and how it
handles secrets, sign-ins, approvals, the vault, prompt injection from outside content, and the boundary between
the assistant's sessions and the server.

Out of scope: the AI engines themselves (Claude Code, Codex, Antigravity, local model servers) and the models'
outputs, except where Kriya One's own handling makes a problem worse; denial of service on a machine you already
control; issues that need an attacker who already has the panel password or shell access to the host.

## Design notes

How Kriya One keeps secrets away from the sessions and treats outside content: [docs/PROMPT-INJECTION.md](docs/PROMPT-INJECTION.md),
[docs/VAULT-SECURITY.md](docs/VAULT-SECURITY.md), and the "Security" notes in [ARCHITECTURE.md](ARCHITECTURE.md).
Host workers on a joined machine (Kriya Host's guard) limit files only: any command, the full network and Docker, the
key files hidden. With Docker, workers can reach everything on that machine, including the hidden key files: an
owner who doesn't want that keeps Docker off that machine. Details: [docs/HOST.md](docs/HOST.md) ("The guard").
SBOMs, vulnerability scanning and image signing: [docs/SECURITY-SUPPLY-CHAIN.md](docs/SECURITY-SUPPLY-CHAIN.md).
