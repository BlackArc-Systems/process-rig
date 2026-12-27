# Skill stacks

A skill stack layers small skills in a fixed order: task, clean, voice, register, brand, format, proof. The stack is written once in the marketplace and exported into a factory as plain OFS skill files. ProcessRig can then give those files to a worker in rank order.

## Order

| Rank | Layer | Owns | Never does |
| --- | --- | --- | --- |
| 1 | task | Structure, facts, length | Voice |
| 2 | clean | Removing AI tells | Adding style |
| 3 | voice | Syntax, rhythm, punctuation | Changing structure or facts |
| 4 | register | Tone for the audience or brand | Changing facts |
| 5 | brand | Logos, colors, fonts, names | Writing prose |
| 6 | format | File type and layout | Changing words |
| 7 | proof | Pass or fail checks, in code | Editing anything |

Proof is not a skill file. It runs as a behavior. See [Behaviors](behaviors.md).

| Phase | Layers |
| --- | --- |
| `write` | task, brand, format |
| `edit` | clean, voice, register |
| `all` | every layer |

## Exported files

`stack export` writes the files into the worker's own skill folder. Any OFS runtime loads them as ordinary skills.

```text
workers/editor/skills/
├── 00-stack-blackarc-runbook/SKILL.md    header
├── 20-humanize/SKILL.md
├── 30-josh-voice/SKILL.md
└── 40-blackarc-voice/SKILL.md
```

The header lists each file with its layer and its SHA-256, in front matter:

```yaml
---
name: stack-blackarc-runbook
description: Stack header.
x-blackarc:
  stackExport:
    stack: blackarc-runbook
    version: 0.1.0
    phase: edit
    source: <sha256 of the stack source>
    files:
      - { path: 20-humanize/SKILL.md, layer: clean, digest: <sha256 of the file bytes> }
      - { path: 30-josh-voice/SKILL.md, layer: voice, digest: <sha256> }
      - { path: 40-blackarc-voice/SKILL.md, layer: register, digest: <sha256> }
---
Apply the layers in order. Facts belong to the task layer. A higher rank wins style ties.
```

## Use a stack in a worker

```yaml
# workers/editor/worker.md front matter
x-blackarc:
  stack: { use: blackarc-runbook, phase: edit }
```

With this line, the loader:

- finds the header whose `stack` matches `use`,
- checks that the header was exported for the same phase,
- checks every listed file exists and still matches its digest,
- allows one file per layer, and only layers in the phase,
- gives the worker the header first, then the files in rank order, then its other skills.

A changed file fails validation with its path. Run `stack export` again after you change a module. A worker with no stack line loads exactly as before.

## Tools

The stack tool lives in the marketplace (`deliverables/scripts/stack.py`). It lints a stack, builds a Claude Code skill from it, exports it into a factory, and checks that an exported copy still matches its source.

## Replay

Three past LinkedIn drafts and one runbook, scored by hand chain against stack: [stack replay](benchmarks/stack-replay.md).
