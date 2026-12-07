---
type: Issue
title: A question shows a Mermaid diagram drawn as a Unicode card
description: "Optional diagram per question: Mermaid source drawn by the vendored ASCII renderer, turned vertical when too wide."
status: open
blocked_by: [0001]
timestamp: 2026-12-07T02:54:51Z
---

## 0005. A question shows a Mermaid diagram drawn as a Unicode card

A question can show a diagram: the model passes Mermaid source and the page draws it as a Unicode card, which fits any width and needs no kitty graphics.

### Scope

- Core schema gains `diagram`, exclusive with `image`.
- The renderer is `renderMermaidASCII` vendored as `claude-mermaid-render` vendors it; a diagram wider than the pane is laid out vertically.
- Source the renderer cannot draw shows as a code block, with no error.

### Acceptance

- A1: a question with `diagram` draws the card on its page. Proof: `claude plugin test .`.
- A2: a diagram wider than the pane is turned vertical and cuts nothing from 80 columns up. Proof: `claude plugin test .`.
- A3: `image` and `diagram` together return an error naming the question. Proof: `claude plugin test .`.
