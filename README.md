# frontend-craft

[简体中文](README.zh-CN.md)

A design skill for coding agents. It makes an agent inherit the layout, hierarchy, and behavior of the pages around the one it is building, then checks the rendered result in a real browser before calling it done.

Design tokens lock values such as colors, font sizes, and radii. They do not lock relationships: where the primary action belongs, which container owns scrolling, what the eye should land on first. Two pages can share every token and still look like different products. frontend-craft is about those relationships, plus a measurement step that catches what reading code cannot.

## Install

```bash
npx skills add Creeper998/frontend-craft
```

Works with Cursor, Claude Code, and Codex. Requires Node.js 22.20 or newer.

When run non-interactively by an agent, the default command may install only for the detected agent, into `.agents/skills/frontend-craft`. To install for all three agents in the current project, run:

```bash
npx -y skills add Creeper998/frontend-craft -a claude-code cursor codex -p -y
```

This installs the skill to `.agents/skills/frontend-craft` for Cursor and Codex and links it into `.claude/skills/frontend-craft` for Claude Code.

The audit script needs a local Chrome or Chromium. It has no npm dependencies and only imports Node built-in modules.

## What it does

### 1. A 7-dimension design grammar with 4 scope levels

Before writing a new page or block, the agent describes the existing product along seven dimensions:

1. Semantics and scope: which title, metadata, and actions belong to a page, a collection, or a single item.
2. Spatial skeleton: shell navigation, content axis and max width, column nesting, scroll ownership, fixed regions.
3. Reading rhythm: a limited type scale, tight spacing inside a group and loose spacing between groups, density, alignment of numbers and lists.
4. Salience and surfaces: how much accent color is allowed, the surface ladder from background to raised to overlay, and the order of separation cues (whitespace first, then surface difference, then an inset hairline).
5. Behavior and time: feedback, focus movement, undo and confirm boundaries, keeping input after a failure, motion causality.
6. Adaptation under constraints: what gives way first when content grows, data is empty, or the screen narrows, and how truncation depends on the kind of data.
7. Identity and expression: graphic motifs, icon weight, tone of voice, consistent terminology.

Each rule is one falsifiable sentence: where it applies, which relationship must hold, what may vary, and a counterexample.

Inheritance follows four scope levels:

1. Site shell: identity, global navigation, base theme, type scale, basic feedback.
2. Page family: pages grouped by the user's task, such as a landing page, a comparison list, a dense workspace, or a settings form. Pages in the same family share the content axis, first-screen structure, and placement of filters and primary actions.
3. Local host container: a block, card, drawer, dialog, or sidebar inserted into a page follows its nearest parent for width, padding, heading level, scroll ownership, and close behavior.
4. State and viewport: when the layout changes at a breakpoint, the semantic relationship is preserved, not the pixel positions.

### 2. Subtraction first

Models tend to add: an eyebrow label, a title, a subtitle, card tags, a paragraph of explanation, and a footnote for every section. frontend-craft asks for an information budget before layout.

Design targets for showcase, product, and landing pages:

- One focus per screen, and one primary action on the first screen.
- About 40 to 100 characters on the first screen, and no more than 8 to 10 separate text blocks.
- At least 45% clean whitespace on the first screen, and the next section stays below the fold.

The audit script uses looser warning thresholds, which apply only with `--profile showcase`:

- At widths of 900px or more, it warns when the first screen has more than 160 characters or more than 14 text blocks. Below 900px, it warns above 140 characters or 12 text blocks.
- It warns when clean whitespace is below 38%, or when more than one section appears on the first screen at widths of 900px or more.
- No warning does not mean the page meets the design targets. Keep reviewing the page against those targets.

Dense workspaces may carry more structured data, but still avoid long explanatory prose, and keep the number of visual groups on one screen around 4, give or take 1.

### 3. A zero-dependency audit in real Chrome

After the first draft, the agent runs the bundled script against a local preview:

```bash
node <skill-dir>/scripts/visual-audit.mjs http://127.0.0.1:3000/new-page \
  --profile showcase --out /tmp/fc-audit --full
```

By default it sweeps 29 widths from 360px to 2560px, and also saves anchor screenshots at 1920, 1440, 440, and 360px. It reports horizontal overflow, overlapping or covered elements, clipped text, small touch targets, low contrast after compositing, broken images, console errors, and the number of distinct and near-duplicate font sizes. With `--profile showcase` it also measures first-screen text volume, text block count, quiet whitespace ratio, and whether a second section intrudes into the first screen. Passing a second URL from a sibling page adds a cross-page comparison of the content axis and heading styles.

Chrome runs with its sandbox enabled. If your environment cannot start the sandbox, for example inside some containers, pass `--no-sandbox` or set `VISUAL_AUDIT_NO_SANDBOX=1`.

If no preview or browser is available, the skill says the page was not checked in a browser instead of claiming it passed.

### 4. Counterfactual ablation

After looking at the screenshots, the agent reviews each suspicious border, nested card, badge, divider, highlight color, or repeated explanation by asking: if this were removed, would grouping, clickability, or recognition actually get worse? If not, it is removed for good. If yes, only the most effective cue stays.

## Workflow

```text
1. Find anchors and bind inheritance
2. Write a minimal design contract
3. Build the skeleton, with assets sharing the same composition
4. Measure and screenshot in a real browser
5. Review from a fresh perspective and run counterfactual ablation
6. Fix root causes and lock in proven invariants
```

Small edits skip the full loop and only check the surrounding layout, wrapping, and contrast.

## Files

| File | Purpose |
| --- | --- |
| `SKILL.md` | Entry point, perception principles, task routing, and the main loop |
| `references/design-grammar.md` | 7-dimension grammar, truncation by data type, 4 scope levels |
| `references/human-perception.md` | Visual crowding, working memory, contrast, and sources |
| `references/visual-assets.md` | Composition contract shared by images and code |
| `references/motion-and-interaction.md` | Motion budgets, easing curves, and spring parameters |
| `references/director-critique.md` | Script usage, metric thresholds, three-scale review, ablation |
| `scripts/visual-audit.mjs` | Headless Chrome audit script |

The skill does not enforce one visual style. Gradients, dark or light themes, rich illustration, and dense professional tools are all fine as long as hierarchy, clarity, and consistency hold.

## License

[MIT](LICENSE)
