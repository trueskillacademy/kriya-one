# Kriya One's source of truth is this repository

Up to 0.4.8, Kriya One was developed inside a larger private codebase (the "company edition": a multi-user
launchpad and its deploy tooling) and exported here: 0.4.8 was ported from there with a scripted three-way merge
(each changed file: this repository's version, the private base, the private head; then a scrub of internal names and
addresses, and the path map of the isolation, e.g. the Kriya Host server side under `server/hosts/`).

**From 0.4.8 on, the direction is reversed. Kriya One changes are made here**, with this repository's tests,
`npm run ci:local` and `docs/RELEASING.md`. Nothing is exported from the private codebase any more.

How the private company edition stays in step (done on its side, not in this repository):

- It **pulls Kriya One from this repository**: it treats a tagged release (`vX.Y.Z`) as an upstream, either as a
  vendored subtree or as a git remote it merges from, and keeps its own additions (the launchpad, company tools,
  its deploy tooling) as a layer on top.
- The path map runs the other way round: `server/hosts/*` here is what the company edition keeps under its own layout;
  the modules removed here for Kriya One (company board, handoffs, SSO, the company database tier) stay its own.
- A fix to Kriya One found in the company edition comes back here as an ordinary pull request (DCO sign-off), so it is
  reviewed and tested here first and reaches both.

What must never come into this repository: company-edition code, internal hostnames, LAN addresses, people's names,
customer data or credentials. `npm run lint` and the release checks don't catch those, so a reviewer looks for them in
every change that comes from elsewhere.
