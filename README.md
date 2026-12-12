# diagramboxes-flow — interactive SysML block diagrams

**diagramboxes-flow** is the 2D interactive front end for
[diagramboxes](https://github.com/mycr0ft/diagramboxes): the same
`layout_di.json` interchange contract, rendered as a rearrangeable React Flow
canvas. The Python library stays the source of truth for layout and notation;
this app is where you drag the picture until it reads right.

## Features

- Dark-themed React Flow canvas over a DI layout: part blocks, reference
  blocks (dashed), state nodes, initial pseudostates, containment
  (composition) edges, attributes as a second line.
- Stereotype labels follow the official SysML v2 typing notation
  (`«part def»`, `«part»`, `«ref»`) — derived from typing, never a second
  stereotype keyword.
- **Port chips**: ports render as labeled chips docked to their block's
  edges; drag a chip along its block edge (clamped 8%–92% of the edge) to
  move the port, and the anchored handle follows.
- **Edge labels**: drag an edge label chip along its route (clamped 6%–94%);
  unmoved labels keep their port-anchored default position.
- **Focus dim**: click a block to highlight its connections (connected edges
  100%, everything else 20%); Esc clears.
- **Export**: writes a DI JSON file with every drag folded back — node
  `bounds`, port chip `offset`s, and edge label `itemPosition`s — so a saved
  arrangement round-trips through the diagramboxes DI contract.

## Run

**Live demo: <https://mycr0ft.github.io/diagramboxes-flow/>** (served from the
committed `docs/` build; refresh it by rebuilding and committing `docs/`).

```
npm install
npm run dev        # vite dev server
npm run build      # production bundle in dist/
npm run preview
```

The demo loads `public/layout_di.json` (the powertrain example produced by
`diagramboxes`/sysmlpy's `to_di`). Swap in any DI JSON from a diagramboxes
render to browse your own model.

## Layout interchange

`layout_di.json` is the seam: `nodes[].bounds` (x, y, w, h in diagram
units), `nodes[].ports[]` (label + offset along the docking edge), and
`edges[].itemPosition` (label position 0–1 along the route; exactly `0.5`
means "never moved"). Exports keep that contract, so diagramboxes can
re-render the same arrangement server-side.

## License

MPL-2.0. See [LICENSE](LICENSE).
