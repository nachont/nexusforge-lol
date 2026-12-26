# NexusForge | Plan the next draft without losing game five

**Category 2 · League of Legends macro scouting and draft management**

A flex champion can cover two roles on a spreadsheet but only one in a lineup. NexusForge shows a coach what each selection costs before the choice becomes permanent.

## Demonstration

Start with the synthetic league. Compare two recommendations in the draft room. Read the next legal actions, then see how many complete five-role lineups remain. Use Coach Mode to make the call or undo it. Run a seeded series simulation and check how often the deciding game actually occurs. Review macro events on the map and export a printable briefing.

## Methodology

We smooth small samples with a Beta prior, show effective sample size and bound the search to three actions. Bipartite matching prevents double counting flex picks. Future depletion is heuristic. A separate historical diagnostic compares Brier score and log loss with a fixed 50% estimate. No professional match accuracy claim is made.

## Engineering story

The initial browser suite passed even though two parsers counted a replayed feed start twice. We reproduced that failure in Node and Python and added a browser regression. JetBrains WebStorm identified unused recency settings during offline inspection. We wired them into the selector. See AI_SHOWCASE.md for the workflow and evidence.

## Before submitting

Add verified public repository, live demo, public YouTube, methodology and AI_SHOWCASE links. Confirm rights and required registrations first. No licensed match data accompanies the demo.
