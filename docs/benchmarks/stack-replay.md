# Skill stacks: hand chain against stack (replay)

Task 17 of the ProcessRig blocks build. Three past LinkedIn drafts and one past runbook, each scored as it was made by hand and again after a run through its stack. Run on 2026-12-27.

- **Hand chain:** the piece as it was made at the time, by running the medium skill, `humanize` and `josh-voice` one after another from memory.
- **Stack:** the same piece run through the built stack skill (`stack-blackarc-post` or `stack-blackarc-runbook`), every layer in order, then every proof check.
- **Findings:** scored tells from `scan_ai_tells.py`, plus struck patterns and gate reasons from `scan_voice.py --brand blackarc`. Posts use the full voice gate. The runbook uses `--strikes-only` (see below).

## Results

| Piece | Words (hand / stack) | AI tells (hand / stack) | Voice findings (hand / stack) | Voice gate (hand / stack) |
| --- | ---: | ---: | ---: | --- |
| LinkedIn draft A: AI desk by desk | 207 / 208 | 0 / 0 | 1 / 0 | fail / pass |
| LinkedIn draft B: learning AI in a plant | 298 / 293 | 0 / 0 | 11 / 0 | fail / pass |
| LinkedIn draft C: a twin next to the ERP | 341 / 310 | 0 / 0 | 6 / 0 | fail / pass |
| Runbook: client operations glance card | 728 / 782 | 22 / 0 | 23 / 0 | fail / pass |
| **Total** | | **22 / 0** | **41 / 0** | **0 of 4 / 4 of 4** |

What the hand chain missed:

- A: only 1 signature device. The full voice gate needs 3.
- B: 10 first-person singular ("I") and 1 hedge. These drafts were written in Josh's own voice, and the BlackArc register does not allow "I". The register layer is the step the hand chain left out.
- C: 6 first-person singular. Same cause.
- Runbook: 23 em dashes (22 over the humanize allowance). The table cells used an em dash to mean "none".

Every number, name and claim is the same in both versions (checked by a diff of every number in each pair). The stack versions changed "I" to "we", moved draft A's link to the first comment, set the dash lists, wrote "none" in empty table cells, and added the runbook task layer's "Use when" and "Source" lines.

## Layers run

| Layer | Posts | Runbook |
| --- | --- | --- |
| task | linkedin-post (draft A: link out of the body) | runbook ("Use when", "Source") |
| brand | blackarc card (no colors in text; brand-check pass) | blackarc card (brand-check pass) |
| format | none in the stack | one-pager: 3-page PDF rendered |
| clean | humanize | humanize (em dashes) |
| voice | josh-voice, medium linkedin | josh-voice, medium blog |
| register | blackarc-voice ("I" to "we") | blackarc-voice |
| proof | ai-tells, voice-scan, post-mechanics, brand-check pass. outbound-check fails (see below) | ai-tells, voice-strikes, brand-check, outbound-check pass |

No layer was skipped.

## Strikes-only voice check for runbooks

A clean 51-word runbook failed `voice-scan` because it had 1 signature device and the gate needs 3. A runbook is plain instructions. It is not meant to read like a post. So `scan_voice.py` now has `--strikes-only`. It fails on any struck pattern and skips the device minimum and caps. The josh-voice module has a second check, `voice-strikes`, and `blackarc-runbook` uses that check in place of `voice-scan`. Posts keep the full gate.

The replayed runbook shows why. After the edit pass it has zero strikes, but the full gate would still fail it for using arrows 8 times and parenthetical numbers 6 times. That is normal in a flow table and is not a caricature.

## Stage loop in ProcessRig

`tests/stack-proof-loop.test.mjs` puts a proof behavior after an edit stage. The proof finds a planted AI tell and returns `pass: false` with the findings as data. Routing in code (`x-blackarc.if` on `/pass`) sends the run back to edit. The editor sees the findings, its second draft passes, and the run ends. Two proof versions are kept. The routing model is never called.

## Limits

- The stack run was not blind. The person running it could see the scanner output. A real stack run works the same way: the proof layer is supposed to send the draft back.
- Drafts B and C were written for a personal brand. Most of their findings come from the BlackArc register rule against "I".
- `outbound-check` fails every post because a post is text, not a .pdf, .docx or .html file. That rule fits files sent to clients, not posts. The check should skip the format rule for posts, or the post stack should leave it out.
- The rule "at most three times, then a person" is not tested. A cached proof result (same draft twice) adds no new version, so a version-based limit could loop. This needs an attempt counter in the host.
- The proof behaviors that carry the real scanners (`ai-tells-scan`, `voice-scan`, `brand-check`, `outbound-check`) are not built. Their scripts live in a private repository, so they belong in the private factories repository and not in this public one. The loop test uses a small stand-in check.
