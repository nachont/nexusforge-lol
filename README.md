# NexusForge | Fearless draft and macro scouting

In a best-of-five, spending a flex pick now can leave two roles competing for the same champion later. NexusForge lets a coach compare the legal replies and the remaining five-role lineups before committing a move.

## Try it locally

Run **python -m http.server 8790 --bind 127.0.0.1** from this directory and open http://127.0.0.1:8790/. No build, login or API key required. Use a recent browser. The included league is synthetic. Data Dragon provides optional portraits. The catalog has local fallbacks.

1. Switch the half-life from 30 to 7 days and compare observed versus adjusted champion results.
2. Open Fearless Draft Room. Preview two recommendations and inspect their legal continuations. Check how many complete lineups remain. Commit manually or undo. Press C for Coach Mode.
3. Run Bo5 twice with the same seed. Inspect game-five reach before interpreting conditional role risk.
4. Review the synthetic replay and dossiers. In Data Lab run diagnostics and export an HTML report for printing.

Use for preparation and review. No game-client integration. Scenario estimates are experimental. Read [methodology](METHODOLOGY.md), [privacy](PRIVACY.md), [verification](PROGRESS.md) and [the engineering story](AI_SHOWCASE.md).

## Reproduce QA

Put Node 22 on PATH for the parity test and use Python 3.12 in a virtual environment.

~~~sh
python -m pip install zstandard==0.26.0
python -B -m unittest discover -s tools/tests -v
node tests/node-smoke.mjs
node tests/lookahead.mjs
node tests/privacy.mjs
node tests/pool.mjs
node tests/series.mjs
node tests/simulation.mjs
node tests/holdout.mjs
node tests/scouting.mjs
node tests/integrity.mjs
node tests/hardening.mjs
node tests/coach.cjs
~~~

Open http://127.0.0.1:8790/tests/runner.html for the 57-test browser suite. The static host needs index.html, _headers, styles, src and tests/runner.html. Keep proprietary files outside every served directory.

## Rights

MIT for project code. Bundled fzstd 0.1.1 carries its [own license](src/vendor/fzstd/LICENSE). No GRID dataset is included. Read the [GRID license](https://github.com/cloud9esports/stl-hackathon-2026-grid-starter/blob/main/LICENSE.md) before any local use.

NexusForge isn't endorsed by Riot Games and doesn't reflect the views or opinions of Riot Games or anyone officially involved in producing or managing Riot Games properties. Riot Games, and all associated properties are trademarks or registered trademarks of Riot Games, Inc.
