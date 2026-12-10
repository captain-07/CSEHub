# Rendered figures (Chapter 4)

Twelve diagrams from [`../02-architecture-and-diagrams.md`](../02-architecture-and-diagrams.md), generated from the Mermaid source that sits beside each one in that file. Every figure exists twice:

- **`.svg`** — vector, use in HTML, GitHub, or a browser (crisp at any zoom).
- **`.png`** — 2200 px on the long edge with a white background, use in Word, LaTeX/pandoc, or a slide deck, which handle SVG inconsistently.

Re-render after editing the Mermaid source:

```bash
npx -y @mermaid-js/mermaid-cli -i figure.mmd -o figure.svg -b white
```

| Figure | File | Pixels (PNG) | Aspect |
| :--- | :--- | :--- | :--- |
| 4.2 Three-tier architecture | `fig-4-2-three-tier-architecture` | 1613 × 2200 | portrait |
| 4.3 Entity-relationship (13 models) | `fig-4-3-entity-relationship-diagram` | 1583 × 2200 | portrait |
| 4.4a DFD Level 0 (context) | `fig-4-4-dfd-level-0-context` | 2200 × 944 | landscape |
| 4.4b DFD Level 1 | `fig-4-4-dfd-level-1-core-processes` | 2200 × 1655 | landscape |
| 4.5 Use case | `fig-4-5-use-case-diagram` | 707 × 2200 | tall |
| 4.6a Activity — reader | `fig-4-6-1-reader-open-an-article-learn-and-optionally-buy` | 441 × 2200 | tall |
| 4.6b Activity — editor | `fig-4-6-2-editor-author-and-publish-an-article` | 689 × 2200 | tall |
| 4.7a Sequence — sign-in & heartbeat | `fig-4-7-1-sign-in-jwt-verification-and-session-heartbeat` | 2200 × 1510 | landscape |
| 4.7b Sequence — streaming RAG | `fig-4-7-2-streaming-rag-question` | 2200 × 1194 | landscape |
| 4.7c Sequence — checkout & webhook | `fig-4-7-3-checkout-and-authoritative-webhook` | 2200 × 1759 | landscape |
| 4.8a Class — domain models | `fig-4-8-1-domain-models-and-the-reaction-manager` | 2200 × 2081 | square |
| 4.8b Class — views & services | `fig-4-8-2-services-views-and-serializers` | 2200 × 1344 | landscape |

## Placement notes

- **Portrait figures (4.2, 4.3)**: full page or 4.5 in wide. The ER diagram has 13 entities with attribute lists; at A4 portrait it is readable at ~9.5 in tall, so give it its own page.
- **Tall figures (4.5, 4.6a, 4.6b)** are long chains, not wide graphs — they are unavoidably thin. Place them on a full page and do not shrink below ~8 in tall, or the labels become ~5 pt. 4.6a especially: 15 steps in a mostly linear chain.
- **Landscape figures** fit a 6.5 in wide column; the sequence diagrams stay legible at 5 in.

## Provenance

Generated from the Mermaid blocks in `02-architecture-and-diagrams.md` via the public renderer endpoint `https://mermaid.ink/svg/<base64url>` and `.../img/<base64url>?type=png`. Nothing here is a screenshot, so no figure can show a model, route or table that the code does not have — if a model changes, edit the Mermaid source and re-render.
