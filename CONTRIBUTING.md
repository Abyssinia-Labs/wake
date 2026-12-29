# Contributing

Thanks for helping. Wake is small and opinionated, so open an issue before
a large change and we'll agree on the shape first.

## Setup

```bash
bun install
bun test
bun run typecheck
bun run lint
```

The Convex component in `packages/convex` has its own checks, run with
vitest in the edge runtime as Convex runs functions:

```bash
bun run --cwd packages/convex test
bun run --cwd packages/convex typecheck
```

[Bun](https://bun.sh) runs everything: never `npm`, `npx`, `pnpm` or
`yarn`. Dependencies are pinned exactly and `bun.lock` is committed.

## Standards

[CLAUDE.md](CLAUDE.md) holds the working standards, for people and agents
alike. In short:

- At most 300 lines a file. TypeScript `strict`, no `any`, no non-null
  assertions, explicit return types on exported functions.
- Anything from the network is `unknown` until a guard in
  `src/contract.ts` narrows it.
- Side effects (git, launchctl, the agents, the Keychain, the network) sit
  behind small functions, so the logic around them is tested with fakes.
- Comments say why, not what.

A change to `wake/v1` is a change to the specification first; open an
issue for it.

## The website

`site/` is wakectl.dev: Astro Starlight, its chrome shadcn/ui on Tailwind in
the risograph inks of `site/src/styles/riso.css`. The shadcn components live
in `site/src/components/ui` (added with `bunx shadcn@latest add <name>`, then
pinned exactly in `site/package.json`); those files keep their upstream shape,
even over the 300-line rule, so a later `add` is a clean diff. Starlight's
overridden parts are in `site/src/components/starlight`; markdown tables and
asides take shadcn's recipes in `site/src/markdown/shadcn.ts`, and code
blocks' copy button comes from `site/src/ec/copy-button.mjs`. `bun run --cwd
site dev` serves it locally; `bun run --cwd site deploy` builds it and deploys
the Cloudflare Worker that serves it, on the Abyssinia Labs account. The spec
page is copied from `docs/spec/wake-v1.md` at build time: edit the spec there.
The changelog pages (`/changelog/`, `/apps/changelog/`) and the hero's
what's-new badge read the repository's `CHANGELOG.md` files at build time,
released versions only: edit those, never the pages.
Both scripts pass `--force`: Astro caches rendered Markdown, and a change to
the Markdown or code-block plugins would otherwise not reach the pages.

## Pull requests

`bun test`, `bun run typecheck` and `bun run lint` pass, the README
says what changed for a person using `wakectl`, and so does an entry under
`## Unreleased` in the changelog (`CHANGELOG.md`, or the package's own).
`bun run changelog check` checks their format; CI also fails a pull request
that changes code people use with no entry, unless a maintainer labels it
`no changelog`. CLAUDE.md says what an entry looks like. Commit subjects are
imperative and under 72 characters; the body says why.

## Releases

```bash
bun run release minor            # wakectl; or patch, major, 1.2.3
bun run release patch --package server
```

From an up-to-date `main`, this makes a `release-<tag>` branch whose one
commit turns Unreleased into the version's dated section and bumps the
version, and prints what to do next: open its pull request, and once it
merges, push the tag from `main`. The release workflow refuses a tag whose
notes are missing, publishes to npm once a maintainer approves the `npm`
environment, and posts the notes as a GitHub release.

### The Mac that tests it

GitHub's Linux builds both Mac executables, and nobody downloads them before
a Mac has run them. That Mac is one of ours: latem runs `release-mac.yml` on
it from the same tag. It builds them again, tests them, and posts their sha256
on the commit, which has to be that of the files GitHub built
(`mac-binaries.yml`). With no answer in ten minutes, GitHub's Mac tests them.

To rehearse it, with nothing published: `gh workflow run mac-binaries.yml`,
and start `release-mac.yml` on `main` in latem.

A Mac is set up for it once:

```sh
latem repo add Abyssinia-Labs/wake --allowed-refs 'main,refs/tags/v*'
latem vars set --repo wake LATEM true
```

Then turn on `release-mac.yml`, and only that one, for the repository in latem.
Give `--allowed-refs` as it is here: without it the machine also takes pull
requests, and in a public repository those are anyone's code.
