### project description

eloquence is an app used to provide real-time feedback to the user in a social setting where they are having a conversation with one or more people. The app listens to the conversation and in real time gives them feedback (through various types of buzzing) about things like going too fast, interrupting, not pausing enough, talking too much, using junk-speech words, vocal fry, etc.

Right now we're focusing on getting the tech behind this right before we worry about deploying on iOS and the perfect UX for it. It's possible the state of audio models is just not there yet.

### terms

- reference voice: audio files with the voice of the user who's getting the coaching
- others: other interlocutors who we are not coaching, we still care what they say for context

### instructions

- there is no remote, no need for PRs, we're the only person working on this
- If you're Codex, use your current model (it will be typically Astra or Sol) for orchestration, planning, assignment, and review. Use GPT-6.1 Sol or GPT-6 Luna (if simple enough of a task) sub-agents to execute work.
- If you're Claude, use your current model (it will be typically Opus) for orchestration, planning, assignment, and review. Use Sonnet or Haiku (if simple enough of a task) sub-agents to execute work.
- Use `./eloquence.py --help` as the entry point for project commands. It lists workflows for users and agents.
- Keep changes simple. Do not add abstractions or features before they are needed.
- Do not add tests unless the user asks for them. A test earns its place only if it checks a measured number whose right value you can work out by hand (show the arithmetic in the case), or a bug you could not notice by using the app.
- Never change a test's expected value to match new output without stating why the old value was wrong.
- Commit your changes once the work is done, unless you're still waiting for human review or approval
- Run `./eloquence.py test` after changing coaching or page code. It is free and deterministic.
- Only run evals when asked. They make paid model calls.
- Only create new docs if you're introducing new information, not repeating what's already documented in code or in other docs. Put how-to in `./eloquence.py --help`, rationale in code comments next to what it explains, dated outside-the-code findings in `research/findings.md`. Never restate code behavior in prose. `research/TODO.md` is there as a task list for the future, that's the future backlog, not state tracking for the current task