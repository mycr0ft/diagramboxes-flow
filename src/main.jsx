import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';

import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  Controls,
  MiniMap,
  applyNodeChanges,
  useNodesState,
  useEdgesState,
  BaseEdge,
  getSmoothStepPath,
  MarkerType,
  Position,
  Handle,
  useInternalNode,
  EdgeLabelRenderer,
  useStore,
  useStoreApi,
  useUpdateNodeInternals,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './index.css';

const PALETTE = {
  part: { fill: '#3d5a80', border: '#7aa2f7' },
  ref: { fill: '#2a6f6a', border: '#4dc4bb', dashed: true },
  state: { fill: '#4a3f85', border: '#9a8cf0' },
  InitialPseudostate: { fill: '#2f7d4f', border: '#5ecf8f', dot: true },
};

// ---- floating-edge geometry (xyflow "floating edges" recipe) ----
const center = r => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });

function borderPoint(fromC, toC, rect) {
  const dx = toC.x - fromC.x, dy = toC.y - fromC.y;
  if (dx === 0 && dy === 0) return { x: fromC.x, y: fromC.y, side: Position.Top };
  const sx = dx === 0 ? Infinity : (rect.width / 2) / Math.abs(dx);
  const sy = dy === 0 ? Infinity : (rect.height / 2) / Math.abs(dy);
  const t = Math.min(sx, sy);
  const x = fromC.x + dx * t, y = fromC.y + dy * t;
  let side = Position.Top;
  if (Math.abs(x - rect.x) < 0.6) side = Position.Left;
  else if (Math.abs(x - rect.x - rect.width) < 0.6) side = Position.Right;
  else if (Math.abs(y - rect.y) < 0.6) side = Position.Top;
  else side = Position.Bottom;
  return { x, y, side };
}

function SysmlNode({ data, id }) {
  const el = data.el;
  const kind = el.ddKind !== 'Node' ? el.ddKind : (el.stereotypes?.[0] || 'part');
  const pal = PALETTE[kind] || PALETTE.part;
  // hidden handles are only there so v12 keeps edges attached to the node;
  // visible port handles carry the real anchors (FloatingEdge resolves them by id)
  const POS = { left: Position.Left, right: Position.Right, top: Position.Top, bottom: Position.Bottom };
  // port labels slide along their own edge of the block; the DI `offset`
  // field (0..1, null = mid-side) is the position and the drag writes it back
  const pct = o => (o == null ? 50 : Math.round(o * 1000) / 10) + '%';
  const CHIP_IN = {
    left: p => ({ left: 6, top: pct(p.offset), transform: 'translateY(-50%)' }),
    right: p => ({ right: 6, top: pct(p.offset), transform: 'translateY(-50%)' }),
    top: p => ({ top: 3, left: pct(p.offset), transform: 'translateX(-50%)' }),
    bottom: p => ({ bottom: 3, left: pct(p.offset), transform: 'translateX(-50%)' }),
  };
  const HANDLE_IN = {
    left: p => ({ top: pct(p.offset) }),
    right: p => ({ top: pct(p.offset) }),
    top: p => ({ left: pct(p.offset) }),
    bottom: p => ({ left: pct(p.offset) }),
  };
  // RF does not re-measure handle bounds when only inline style moves the
  // handle; request a re-measure whenever a port offset changes so the
  // port-anchored edges follow the port square.
  const updateNodeInternals = useUpdateNodeInternals();
  const offsetsKey = (el.ports || []).map(p => p.offset).join(',');
  useEffect(() => { updateNodeInternals(id); }, [id, offsetsKey, updateNodeInternals]);
  // drag a label along its block edge. RF's node wrapper stops propagation on
  // pointerdown, so React synthetic handlers inside a node never fire; catch
  // the pointer in the capture phase on document before RF ever sees it.
  useEffect(() => {
    const start = ev => {
      const chip = ev.target && ev.target.closest && ev.target.closest('.port-chip');
      if (!chip || chip.dataset.node !== id) return;
      ev.preventDefault();
      ev.stopPropagation();
      const axis = chip.dataset.axis;
      const label = chip.dataset.port;
      const b = chip.parentElement.getBoundingClientRect();
      const span = axis === 'y' ? b.height : b.width;
      const move = e => {
        const t = axis === 'y' ? e.clientY - b.top : e.clientX - b.left;
        data.onChipMove && data.onChipMove(id, label,
          Math.min(0.92, Math.max(0.08, t / span)));
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    };
    document.addEventListener('pointerdown', start, true);
    return () => document.removeEventListener('pointerdown', start, true);
  }, [id, data.onChipMove]);
  const handles = <React.Fragment>
    <Handle type="source" position={Position.Top} style={{ visibility: 'hidden' }} isConnectable={false} />
    <Handle type="target" position={Position.Top} style={{ visibility: 'hidden' }} isConnectable={false} />
    {(el.ports || []).map(p => (
      <Handle key={p.label} id={p.label}
        type={p.direction === 'out' ? 'source' : 'target'} position={POS[p.side] || Position.Top}
        className="port-tab"
        style={{
          background: pal.border, border: '1.4px solid #0d121c',
          ...((p.side === 'left' || p.side === 'right')
            ? { width: 8, height: 12 }   // tab on a vertical edge
            : { width: 12, height: 8 }),  // tab on a horizontal edge
          ...(HANDLE_IN[p.side] ? HANDLE_IN[p.side](p) : {}),
        }}
        isConnectable={false} />
    ))}
  </React.Fragment>;
  if (pal.dot) return <React.Fragment>
    {handles}
    <div className="node-dot" style={{ background: pal.fill, borderColor: pal.border }} />
  </React.Fragment>;
  const isContainer = data.childCount > 0;
  const attrs = el.attributes || [];
  // shrink long names on small boxes instead of clipping them
  const widthPx = el.bounds[2] * 2;
  const fs = Math.min(12, Math.max(7, (widthPx - 14) / (el.name.length * 0.62)));
  const fit = fs < 11.5;
  // keyword line from the DI stereotypes; a part usage always names its type
  // ("engine : Engine"), so an untyped part is a definition and renders «part def»
  const st = el.stereotypes && el.stereotypes[0];
  const stereo = st ? '«' + (st === 'part' && !el.name.includes(':') ? 'part def' : st) + '»' : null;
  const chips = (el.ports || []).filter(p => p.labelInside)
    .map(p => {
      const axis = p.side === 'left' || p.side === 'right' ? 'y' : 'x';
      return <span key={p.label} className="port-chip nodrag nopan" style={CHIP_IN[p.side](p)}
        data-node={id} data-port={p.label} data-axis={axis}>{p.label}</span>;
    });
  return (
    <React.Fragment>{handles}
    <div className={'sysml-box' + (isContainer ? ' container' : '') +
        (pal.dashed || el.dashed ? ' dashed' : '') + (el.rounded || isContainer ? ' rounded' : '')}
      style={{ width: '100%', height: '100%', background: pal.fill, borderColor: pal.border }}>
      {chips}
      {isContainer
        ? <span className="box-title">{stereo && <span className="stereo">{stereo}</span>}{el.name}</span>
        : <span className="box-label" style={fit ? { fontSize: Math.round(fs * 2) / 2, letterSpacing: 0 } : undefined}>
            {stereo && <span className="stereo">{stereo}</span>}{el.name}
          </span>}
      {attrs.map(a => <span key={a} className="box-attr">{a}</span>)}
    </div>
    </React.Fragment>
  );
}

function FloatingEdge(props) {
  const { source, target, data } = props;
  // primitive selector: v12 mutates nodeLookup in place, so map identity is useless here
  const selectedId = useStore(s => {
    for (const n of s.nodeLookup.values()) if (n.selected) return n.id;
    return null;
  });
  const src = useInternalNode(source);
  const tgt = useInternalNode(target);
  // the edge label is a draggable chip; DI `itemPosition` (0..1 along the
  // path) is where it sits. The label div is portaled out of the SVG, so a
  // hidden twin of the path measures points-to-percentage conversions.
  const pathRef = useRef(null);
  const [lp, setLp] = useState(null);
  useEffect(() => {
    const start = ev => {
      const chip = ev.target && ev.target.closest && ev.target.closest('.edge-chip');
      if (!chip || chip.dataset.edge !== props.id) return;
      ev.preventDefault();
      ev.stopPropagation();
      const p = document.querySelector('path[data-edge-path="' + props.id + '"]');
      const move = e => {
        if (!p) return;
        const m = p.getScreenCTM();
        const sx = (e.clientX - m.e) / m.a, sy = (e.clientY - m.f) / m.d;
        const len = p.getTotalLength(), N = 64;
        let best = 0, bd = Infinity;
        for (let i = 0; i <= N; i++) {
          const q = p.getPointAtLength(i / N * len);
          const d = (q.x - sx) * (q.x - sx) + (q.y - sy) * (q.y - sy);
          if (d < bd) { bd = d; best = i; }
        }
        data.onLabelMove && data.onLabelMove(props.id,
          Math.min(0.94, Math.max(0.06, best / N)));
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    };
    document.addEventListener('pointerdown', start, true);
    return () => document.removeEventListener('pointerdown', start, true);
  }, [props.id, data?.onLabelMove]);
  if (!src?.measured?.width || !tgt?.measured?.width) return null;
  const rect = n => ({ x: n.internals.positionAbsolute.x, y: n.internals.positionAbsolute.y,
    width: n.measured.width, height: n.measured.height });
  // anchor on the named port handle when the edge carries one, else the node border
  const anchor = (n, portId, kind, otherRect) => {
    if (portId) {
      const hb = n.internals.handleBounds?.[kind]?.find(h => h.id === portId);
      if (hb) return { x: n.internals.positionAbsolute.x + hb.x + hb.width / 2,
        y: n.internals.positionAbsolute.y + hb.y + hb.height / 2, side: hb.position };
    }
    const s = rect(n), c = center(s), oc = center(otherRect), sp = borderPoint(c, oc, s);
    return sp;
  };
  const s = rect(src), t = rect(tgt);
  const sp = anchor(src, data?.sourcePort, 'source', t);
  const tp = anchor(tgt, data?.targetPort, 'target', s);
  const [path, labelX, labelY] = getSmoothStepPath({
    sourceX: sp.x, sourceY: sp.y, sourcePosition: sp.side,
    targetX: tp.x, targetY: tp.y, targetPosition: tp.side,
    borderRadius: 6, offset: 0,
  });
  const keep = selectedId === null || props.source === selectedId || props.target === selectedId;
  // once the user drags the label, itemPosition (0..1 along the path) wins;
  // before that, port-anchored edges label beside the source port so the
  // midpath label cannot land on a nested box (e.g. fuelLevel in the vehicle).
  // a DI itemPosition of exactly 0.5 counts as "not yet moved".
  useEffect(() => {
    const pos = typeof data?.itemPosition === 'number'
      ? Math.min(0.94, Math.max(0.06, data.itemPosition)) : null;
    if (pos == null || !pathRef.current) return;
    const len = pathRef.current.getTotalLength();
    const pt = pathRef.current.getPointAtLength(pos * len);
    setLp(prev => prev && Math.abs(prev[0] - pt.x) < 0.5 && Math.abs(prev[1] - pt.y) < 0.5
      ? prev : [pt.x, pt.y]);
  });
  let lx = labelX, ly = labelY;
  if (lp) { lx = lp[0]; ly = lp[1]; }
  else if (data?.sourcePort) {
    const off = { left: [-56, 0], right: [56, 0], top: [0, -18], bottom: [0, 18] }[sp.side];
    if (off) { lx = sp.x + off[0]; ly = sp.y + off[1]; }
  }
  return (
    <>
      <g style={{ opacity: keep ? 1 : 0.2 }}>
        <BaseEdge path={path} markerEnd={props.markerEnd} />
        {/* hidden twin of the edge path: drag math measures points along it */}
        <path ref={pathRef} d={path} data-edge-path={props.id}
          fill="none" stroke="none" pointerEvents="none" />
      </g>
      {data?.label && <EdgeLabelRenderer>
        <div className="edge-chip nodrag nopan" data-edge={props.id} style={{
          position: 'absolute', transform: 'translate(-50%, -50%) translate(' + lx + 'px, ' + ly + 'px)',
          color: '#e8ecf4', fontSize: 11, lineHeight: '15px', whiteSpace: 'nowrap',
          background: '#0d121c', border: '1px solid rgba(122,162,247,0.35)',
          borderRadius: 4, padding: '1px 5px', cursor: 'move',
          pointerEvents: 'all', userSelect: 'none', touchAction: 'none',
          opacity: keep ? 1 : 0.2,
        }}>{data.label}</div>
      </EdgeLabelRenderer>}
    </>
  );
}

// part containment: filled diamond at the CONTAINING end, drawn when a part is
// dragged out of the container that owned it (it detaches but stays related)
function ContainmentEdge({ source, target }) {
  const selectedId = useStore(s => {
    for (const n of s.nodeLookup.values()) if (n.selected) return n.id;
    return null;
  });
  const src = useInternalNode(source);
  const tgt = useInternalNode(target);
  if (!src?.measured?.width || !tgt?.measured?.width) return null;
  const rect = n => ({ x: n.internals.positionAbsolute.x, y: n.internals.positionAbsolute.y,
    width: n.measured.width, height: n.measured.height });
  const s = rect(src), t = rect(tgt);
  const sp = borderPoint(center(s), center(t), s);
  const tp = borderPoint(center(t), center(s), t);
  const keep = selectedId === null || source === selectedId || target === selectedId;
  const path = 'M ' + sp.x + ' ' + sp.y + ' L ' + tp.x + ' ' + tp.y;
  const ang = Math.atan2(tp.y - sp.y, tp.x - sp.x);
  const L = 9, W = 4.5; // diamond length / half-width
  const mx = sp.x + Math.cos(ang) * L, my = sp.y + Math.sin(ang) * L;
  const px = -Math.sin(ang) * W, py = Math.cos(ang) * W;
  const diamond = sp.x + ',' + sp.y + ' ' + (mx + px) + ',' + (my + py) + ' ' +
    (sp.x + 2 * L * Math.cos(ang)) + ',' + (sp.y + 2 * L * Math.sin(ang)) + ' ' +
    (mx - px) + ',' + (my - py);
  return (
    <g style={{ opacity: keep ? 1 : 0.2 }}>
      <BaseEdge path={path} style={{ stroke: '#7aa2f7', strokeWidth: 1.6 }} />
      <polygon points={diamond} fill="#7aa2f7" stroke="#0d121c" strokeWidth="1" />
    </g>
  );
}

const nodeTypes = { sysml: SysmlNode };
const edgeTypes = { floating: FloatingEdge, containment: ContainmentEdge };

// ---- to_di -> React Flow ----
function buildView(d, S, chipMove, labelMove) {
  const nodes = [], childCount = {};
  (function flat(list, parentId, po) {
    for (const el of list) {
      const [bx, by, w, h] = el.bounds;
      // RF parent-relative positions must be scaled like the root coords are
      const x = parentId ? (bx - po.x) * S : bx * S, y = parentId ? (by - po.y) * S : by * S;
      childCount[parentId] = (childCount[parentId] || 0) + 1;
      nodes.push({
        id: el.localId, parentId: parentId || undefined,
        type: 'sysml', draggable: true,
        position: { x, y },
        data: { el, childCount: (el.ownedElement || []).length,
          onChipMove: chipMove ? (nid, label, off) => chipMove(el.localId, label, off) : undefined },
        style: { width: w * S, height: h * S },
      });
      if (el.ownedElement) flat(el.ownedElement, el.localId, { x: bx, y: by });
    }
  })(d.ownedElement, null, null);
  const edges = d.edges.map(e => ({
    id: e.localId, source: e.source, target: e.target,
    sourceHandle: e.sourcePort?.label, targetHandle: e.targetPort?.label,
    type: 'floating', data: { label: e.label || undefined,
      // 0.5 == engine default "label at midpath"; only a moved label carries a
      // number, so untouched labels keep their smart port-side placement
      itemPosition: e.itemPosition === 0.5 ? undefined : e.itemPosition,
      sourcePort: e.sourcePort?.label, targetPort: e.targetPort?.label,
      onLabelMove: labelMove ? (eid, t) => labelMove(e.localId, t) : undefined },
    markerEnd: e.targetStyle === 'open'
      ? { type: MarkerType.ArrowClosed, color: '#7aa2f7', width: 14, height: 14 } : undefined,
    style: { stroke: '#7aa2f7', strokeWidth: 1.6 },
  }));
  return { nodes, edges };
}

const countShapes = list =>
  list.reduce((n, el) => n + 1 + (el.ownedElement ? countShapes(el.ownedElement) : 0), 0);

function exportLayout(payload, key, nodes, edges, S) {
  const out = structuredClone(payload);
  const dgm = out[key];
  const byId = new Map(nodes.map(n => [n.id, n]));
  // dragged edge labels: write itemPosition back into the model edge
  const edgePos = new Map((edges || [])
    .filter(e => typeof e.data?.itemPosition === 'number')
    .map(e => [e.id, e.data.itemPosition]));
  const abs = id => {
    let n = byId.get(id), x = n.position.x, y = n.position.y;
    while (n.parentId) { n = byId.get(n.parentId); x += n.position.x; y += n.position.y; }
    return { x: x / S, y: y / S };
  };
  (function walk(list) {
    for (const el of list) {
      const n = byId.get(el.localId);
      if (n) { const a = abs(el.localId); el.bounds = [a.x, a.y, el.bounds[2], el.bounds[3]];
        if (el.ports && n.data.el.ports) el.ports = n.data.el.ports; }
      if (el.ownedElement) walk(el.ownedElement);
    }
  })(dgm.ownedElement);
  for (const de of dgm.edges || []) {
    if (edgePos.has(de.localId)) de.itemPosition = edgePos.get(de.localId);
  }
  const blob = new Blob([JSON.stringify(out, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = 'layout_di_moved.json'; a.click();
}

const S = 2; // layout units -> px

function Flow({ payload, viewKey, setViewKey }) {
  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);
  const [status, setStatus] = useState('loading...');
  // user slid a port label: write the 0..1 offset back into that node's model
  const chipMove = useCallback((id, label, off) => {
    setNodes(ns => ns.map(n => {
      if (n.id !== id) return n;
      return {
        ...n,
        data: {
          ...n.data,
          el: {
            ...n.data.el,
            ports: (n.data.el.ports || []).map(p => p.label === label ? { ...p, offset: off } : p)
          }
        }
      };
    }));
  }, [setNodes]);

  // user slid an edge label along its edge: write itemPosition (0..1) back
  const labelMove = useCallback((eid, t) => {
    setEdges(es => es.map(e => e.id === eid
      ? { ...e, data: { ...e.data, itemPosition: t } } : e));
  }, [setEdges]);

  useEffect(() => {
    const { nodes: n, edges: e } = buildView(payload[viewKey], S, chipMove, labelMove);
    setNodes(n);
    setEdges(e); // FloatingEdge renders null until nodes are measured, then fills in
    const d = payload[viewKey];
    setStatus(`${viewKey}: ${countShapes(d.ownedElement)} shapes, ${d.edges.length} edges` +
      ', drag to rearrange, drag port labels along the block edge,\n' +
      'drag edge labels along the line, drag a part out of its container to\n' +
      'detach (containment diamond), Esc clears, export saves layout');
  }, [viewKey, payload, setNodes, setEdges, chipMove, labelMove]);

  // drag a part out of its container to detach it (containment diamond appears);
  // drop it into any «part» box to hand ownership there (diamond goes away)
  const store = useStoreApi();
  const onNodeDragStop = useCallback((_, node) => {
    const lookup = store.getState().nodeLookup;
    const nOf = id => lookup.get(id);
    const abs = id => { const n = nOf(id); return { x: n.internals.positionAbsolute.x, y: n.internals.positionAbsolute.y }; };
    const dims = n => ({ w: n.measured.width, h: n.measured.height });
    const a = abs(node.id), d = dims(nOf(node.id));
    const c = { x: a.x + d.w / 2, y: a.y + d.h / 2 };
    const under = n => { let p = n; while (p) { if (p.id === node.id) return true; p = p.parentId ? nOf(p.parentId) : null; } return false; };
    let best = null, area = Infinity;
    for (const n of lookup.values()) {
      if (under(n)) continue;
      const el = n.data?.el;
      if (!el || el.ddKind === 'InitialPseudostate' || el.stereotypes?.[0] !== 'part') continue;
      const r = abs(n.id), dz = dims(n);
      if (c.x >= r.x && c.x <= r.x + dz.w && c.y >= r.y && c.y <= r.y + dz.h) {
        const ar = dz.w * dz.h;
        if (ar < area) { area = ar; best = { id: n.id, ...r }; }
      }
    }
    const oldParent = nOf(node.id).parentId || null;
    if (best && best.id === oldParent) return;
    if (best) {
      setNodes(ns => ns.map(n => n.id === node.id
        ? { ...n, parentId: best.id, position: { x: a.x - best.x, y: a.y - best.y } } : n));
      setEdges(es => es.filter(e => e.id !== 'c:' + node.id));
    } else if (oldParent) {
      setNodes(ns => ns.map(n => n.id === node.id
        ? { ...n, parentId: undefined, position: { x: a.x, y: a.y } } : n));
      setEdges(es => es.filter(e => e.id !== 'c:' + node.id)
        .concat({ id: 'c:' + node.id, source: oldParent, target: node.id,
          type: 'containment', data: {} }));
    }
  }, [setNodes, setEdges, store]);

  useEffect(() => {
    const h = ev => {
      if (ev.key === 'Escape') setNodes(ns => ns.map(n => (n.selected ? { ...n, selected: false } : n)));
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [setNodes]);

  return (
    <>
      <div className="bar">
        <select value={viewKey} onChange={ev => setViewKey(ev.target.value)}>
          <option value="powertrain">powertrain (interconnection)</option>
          <option value="statechart">statechart (states)</option>
        </select>
        <button id="export" onClick={() => exportLayout(payload, viewKey, nodes, edges, S)}>export layout</button>
        <span id="status">{status}</span>
      </div>
      <div className="canvas">
        <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
          onNodesChange={onNodesChange} onEdgesChange={onEdgesChange}
          onNodeDragStop={onNodeDragStop}
          fitView fitViewOptions={{ padding: 0.25, maxZoom: 3 }}
          minZoom={0.2} maxZoom={5}
          proOptions={{ hideAttribution: false }}>
          <Background color="#223048" gap={16} />
          <MiniMap position="bottom-left" pannable={false} zoomable={false} bgColor="#10151f" maskColor="rgba(13,18,28,0.75)"
            nodeColor={() => '#3d5a80'} />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
    </>
  );
}

function App() {
  const [payload, setPayload] = useState(null);
  const [viewKey, setViewKey] = useState('powertrain');
  const [err, setErr] = useState(null);
  useEffect(() => {
    fetch('./layout_di.json')
      .then(r => { if (!r.ok) throw new Error('json ' + r.status); return r.json(); })
      .then(setPayload)
      .catch(e => setErr(String(e)));
  }, []);
  if (err) return <div className="bar"><span id="status">load failed: {err}</span></div>;
  if (!payload) return <div className="bar"><span id="status">loading...</span></div>;
  return <Flow payload={payload} viewKey={viewKey} setViewKey={setViewKey} />;
}

createRoot(document.getElementById('root')).render(
  <ReactFlowProvider><App /></ReactFlowProvider>);
