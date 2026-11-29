# Team workflow: contributing to hxsnap without stepping on toes

Status: current, 2026-11-29 (repo newadays/hxsnap, main @ e9118e3).

## What the repo looks like today
- One branch (`main`), no PRs, no CLAUDE.md, no docs/ folder, no CI.
- Gbenga wrote ~30 of 32 commits, straight to main, in fast bursts. Shritik (devkots) and
  Nick each edited the README once. Shritik is the hackathon team lead.
- Layout: `public/` (frontend, Cloudflare Pages), `worker/` (Cloudflare Worker API + agent),
  `eval/`, `data-pipeline/`.

## Suggested ground rules (propose these to the team, don't impose them)
1. **Branch + PR for everything**, even small changes; Gbenga can keep committing to main
   during the hackathon if the team prefers speed, but others use branches.
2. **Own a lane.** Suggested split for the hackathon:
   - Gbenga: agent, worker, eval (the core he built).
   - Shritik: demo, clinical content, presentation, project page.
   - Nick: integration layer (export panel: HL7 / Dragon Copilot JSON), `docs/`, and
     clinical review of eval fixtures. These touch new files, so few conflicts.
3. Pull before you start, keep PRs small, and say in chat which files you're editing.
4. Never commit secrets (Anthropic key, Cloudflare tokens). Use `wrangler secret`.
5. Synthetic data only (hackathon rule and good practice).

## Should you clone locally and use Claude Code there?
**Yes, for building; this cloud thread is better for research and docs.**
- Local pros: run `npm run dev` / `wrangler dev`, the eval, and the Dragon Copilot sandbox;
  test dictation in your own browser; Claude Code sees errors directly.
- Local cons: your laptop needs Node 22+, git, Wrangler; keys stay on your machine.
- Steps: `git clone https://github.com/newadays/hxsnap && cd hxsnap`,
  `git switch -c nick/<topic>`, run `claude` in the folder, push the branch, open a PR.
- Add a short `CLAUDE.md` (agreed with Gbenga) so everyone's Claude follows the same rules:
  layout, how to run, "never push to main", "synthetic data only".

## Where this knowledge base lives
Here, in `docs/integration/`. Update the topic file and its row in README.md when something changes.
