import React, {
  useRef,
  useEffect,
  useMemo,
  useImperativeHandle,
  forwardRef,
  useState,
  useCallback,
  useContext,
} from "react";
import * as d3 from "d3";
import SmilesDrawer from "smiles-drawer";
import { getApiUrl } from '../../config/api';
import { processData, computeCanonicalBands, applyHierarchicalLayout, SUB_COL_GAP, GEN_GAP, ROW_SPACING } from "./utils/graphProcessing";
import { getSchemeColor, getTypeColor } from "./utils/colorSchemes";
import { safeId, normalizeColor } from "./utils/svgLayout";
import { ThemeContext } from "../ThemeProvider/ThemeProvider";
import NodeInfoPanel from "./NodeInfoPanel";
import ProteinDialog from "../ProteinDialog";
import EmbeddedColorPicker from "./utils/EmbeddedColorPicker";
import compoundMapJson from "../SearchPanel/compound_map.json";
import {
  TEXT_KINDS,
  nodeTextId,
  createTextBox,
  reconcileNodeText,
  drawCanvasText,
  hitTestCanvasText,
  resolveTextPosition,
  textItemToSvg,
} from "../CanvasText/textSystem";

const _compoundNameMap = new Map();
compoundMapJson.forEach(c => _compoundNameMap.set(c.compound_id, c.name));

const STRUCT_TEX = 1024;    // offscreen canvas resolution
const STRUCT_WORLD_H = 84;  // world-unit height for structure images

const _ELEM_DARK = { C:'#cbd5e1',O:'#ef4444',N:'#3b82f6',S:'#eab308',P:'#f97316',F:'#22c55e',Cl:'#14b8a6',Br:'#d97706',I:'#8b5cf6',H:'#cbd5e1' };
const _ELEM_LIGHT = { C:'#334155',O:'#dc2626',N:'#2563eb',S:'#ca8a04',P:'#ea580c',F:'#16a34a',Cl:'#0d9488',Br:'#b45309',I:'#7c3aed',H:'#334155' };

const _parseMol = (molText) => {
  const lines = molText.split('\n');
  let countsIdx = 3;
  for (let i = 0; i < Math.min(lines.length, 10); i++) {
    if (/^\s*\d+\s+\d+/.test(lines[i]) && lines[i].includes('V2000')) { countsIdx = i; break; }
  }
  const counts = lines[countsIdx].trim().split(/\s+/);
  const nAtoms = parseInt(counts[0]) || 0;
  const nBonds = parseInt(counts[1]) || 0;
  const atoms = [];
  for (let i = 0; i < nAtoms; i++) {
    const p = lines[countsIdx + 1 + i]?.trim().split(/\s+/);
    if (!p || p.length < 4) continue;
    atoms.push({ x: parseFloat(p[0]), y: parseFloat(p[1]), symbol: p[3] });
  }
  const bonds = [];
  for (let i = 0; i < nBonds; i++) {
    const p = lines[countsIdx + 1 + nAtoms + i]?.trim().split(/\s+/);
    if (!p || p.length < 3) continue;
    bonds.push({ a1: parseInt(p[0]) - 1, a2: parseInt(p[1]) - 1, type: parseInt(p[2]) || 1 });
  }
  return { atoms, bonds };
};

const _renderMol = (mol, size, isDark) => {
  const canvas = document.createElement('canvas');
  canvas.width = size; canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!mol.atoms.length) return null;
  const colors = isDark ? _ELEM_DARK : _ELEM_LIGHT;
  const def = isDark ? '#cbd5e1' : '#334155';
  let axMin=Infinity,ayMin=Infinity,axMax=-Infinity,ayMax=-Infinity;
  mol.atoms.forEach(a => { axMin=Math.min(axMin,a.x);ayMin=Math.min(ayMin,a.y);axMax=Math.max(axMax,a.x);ayMax=Math.max(ayMax,a.y); });
  const aw=axMax-axMin||1,ah=ayMax-ayMin||1;
  const pad=size*0.12,usable=size-pad*2,scale=Math.min(usable/aw,usable/ah);
  const ox=(size-aw*scale)/2-axMin*scale,oy=(size-ah*scale)/2-ayMin*scale;
  const tx=a=>a.x*scale+ox,ty=a=>size-(a.y*scale+oy);
  const bw=Math.max(2,scale*0.06),bg=Math.max(3,scale*0.08);
  ctx.strokeStyle=def; ctx.lineWidth=bw; ctx.lineCap='round';
  mol.bonds.forEach(b => {
    const a1=mol.atoms[b.a1],a2=mol.atoms[b.a2]; if(!a1||!a2)return;
    const x1=tx(a1),y1=ty(a1),x2=tx(a2),y2=ty(a2);
    if(b.type===1){ ctx.beginPath();ctx.moveTo(x1,y1);ctx.lineTo(x2,y2);ctx.stroke(); }
    else if(b.type===2){ const dx=x2-x1,dy=y2-y1,d=Math.sqrt(dx*dx+dy*dy)||1,nx=-dy/d*bg/2,ny=dx/d*bg/2; ctx.beginPath();ctx.moveTo(x1+nx,y1+ny);ctx.lineTo(x2+nx,y2+ny);ctx.stroke();ctx.beginPath();ctx.moveTo(x1-nx,y1-ny);ctx.lineTo(x2-nx,y2-ny);ctx.stroke(); }
    else{ const dx=x2-x1,dy=y2-y1,d=Math.sqrt(dx*dx+dy*dy)||1,nx=-dy/d*bg,ny=dx/d*bg; ctx.beginPath();ctx.moveTo(x1,y1);ctx.lineTo(x2,y2);ctx.stroke();ctx.beginPath();ctx.moveTo(x1+nx,y1+ny);ctx.lineTo(x2+nx,y2+ny);ctx.stroke();ctx.beginPath();ctx.moveTo(x1-nx,y1-ny);ctx.lineTo(x2-nx,y2-ny);ctx.stroke(); }
  });
  const fs=Math.max(14,Math.min(scale*0.32,48));
  ctx.font=`bold ${fs}px "Inter",sans-serif`;ctx.textAlign='center';ctx.textBaseline='middle';
  mol.atoms.forEach(a => {
    if(a.symbol==='C')return;
    const ax=tx(a),ay=ty(a),lw=ctx.measureText(a.symbol).width+4;
    ctx.clearRect(ax-lw/2,ay-fs/2-2,lw,fs+4);
    ctx.fillStyle=colors[a.symbol]||def; ctx.fillText(a.symbol,ax,ay);
  });
  canvas._aspect=1; return canvas;
};

const _renderNameTex = (name, size, isDark) => {
  const canvas = document.createElement('canvas');
  canvas.width=size; canvas.height=size;
  const ctx=canvas.getContext('2d');
  const fg=isDark?'#a5b4fc':'#4f46e5';
  const fs=Math.min(size*0.18,120);
  ctx.font=`600 ${fs}px "Inter",sans-serif`;
  ctx.textAlign='center'; ctx.textBaseline='middle';
  const words=name.split(/\s+/),lines=[]; let line='';
  words.forEach(w => { const t=line?line+' '+w:w; if(ctx.measureText(t).width>size*0.85&&line){lines.push(line);line=w;}else{line=t;} });
  if(line)lines.push(line);
  const lh=fs*1.25,totalH=lines.length*lh,startY=(size-totalH)/2+lh/2;
  ctx.fillStyle=fg;
  lines.forEach((l,i)=>ctx.fillText(l,size/2,startY+i*lh));
  canvas._aspect=1; return canvas;
};

// Compute a stable search identity from C compounds (immune to Z/cofactor filtering).
// Only changes when a genuinely new search produces different compound results.
const _computeSearchId = (data) => {
  if (!data || !data.length) return '';
  const compounds = new Set();
  for (const r of data) {
    if (r.compound_generation) {
      for (const c of Object.keys(r.compound_generation)) {
        if (c[0] === 'C') compounds.add(c);
      }
    }
  }
  return [...compounds].sort().join(',');
};

const GraphRendererCanvas = forwardRef(
  (
    {
      data,
      currentGeneration,
      minVisibleGeneration = 0,
      maxGeneration,
      containerRef,
      height = 600,
      isFullscreen,
      pairColorMap = {},
      showOverlay = false,
      edgeOpacity = 0.7,
      edgeThickness = 1.0,
      spacingScale = 1.0,
      nodeScale = 1.0,
      fontScale = 1.0,
      nodeAvoidance = true,
      colorMode = 'generation',
      colorScheme = 'viridis',
      customPalette = null,
      hueShift = 0,
      satScale = 1.0,
      valScale = 1.0,
      bgColor = '',
      gridColor = '',
      showNodeNames = false,
      showStructures = false,
      curvedEdges = true,
      brushMode = false,
      brushColor = '#ff0000',
      textMode = false,
      setTextMode,
      showNodeLabels = true,
      onTextSelectionChange,
      showGrid = true,
      gridSize = 48,
      snapToGrid = false,
      nodeOpacity = 1.0,
      onQuickSearch,
    },
    ref
  ) => {
    const { dark, themeName } = useContext(ThemeContext);
    const canvasRef = useRef(null);
    const nodesRef = useRef([]); // static node array (no physics)
    const zoomRef = useRef(null);
    const transformRef = useRef(d3.zoomIdentity);
    const [collapsedRoots, setCollapsedRoots] = useState(new Set()); // reaction-side nodes acting as collapse pivots
    const [hiddenIds, setHiddenIds] = useState(new Set());
    const [ctrlHeld, setCtrlHeld] = useState(false);
    const [ctxMenu, setCtxMenu] = useState(null); // { x, y } screen coords
    const positionCacheRef = useRef({}); // persistent nodeId → {x,y}
    const dirtyRef = useRef(false);      // rAF batching flag
    const rafIdRef = useRef(null);       // rAF handle
    const hoveredNodeRef = useRef(null); // id of node under cursor (for edge highlight)
    const pinnedNodesRef = useRef(new Set()); // pinned node IDs (click-to-hold)
    const lockedNodesRef = useRef(new Set()); // locked (immovable) node IDs
    const smilesDataRef = useRef({});
    const structTexRef = useRef(new Map()); // Map<compoundId, canvas>
    const structTexThemeRef = useRef(null); // tracks which theme the cached textures were rendered for
    const nodeDisplayRef = useRef(showStructures);
    nodeDisplayRef.current = showStructures;
    const selBoxRef = useRef(null);           // ctrl+drag selection rect {x1,y1,x2,y2}
    const multiDragRef = useRef(null);        // [{node,offX,offY}] for group drag
    const [selectedNodes, setSelectedNodes] = useState([]);
    const [proteinDialogEc, setProteinDialogEc] = useState(null); // EC number for protein viewer
    const drawRef = useRef(null);        // always points to latest draw fn
    const syncSelectionRef = useRef(null); // always points to latest syncSelection
    const needsFitRef = useRef(true);    // auto-fit view on first layout / new data
    const prevDataRef = useRef(null);    // track data identity for auto-fit
    const prevSearchIdRef = useRef('');  // content-based search identity (C compounds)
    const prevSpacingRef = useRef(spacingScale); // track spacing for bidirectional spread
    const annotationsRef = useRef([]);     // Non-text annotations (lines) imported from SVG
    const textItemsRef = useRef([]);       // The sole source of truth for editable canvas text
    const textLayoutRef = useRef(new Map());
    const [selectedTextId, setSelectedTextId] = useState(null);
    // Imported SVG positions — persists across generation changes so nodes
    // that become visible later use the imported positions instead of computing fresh ones.
    // Keyed by safeId(nodeId) → { x, y }. Cleared on new data / reset layout.
    const importedPositionsRef = useRef(new Map());
    const genMapRef = useRef([]);        // compact generation mapping from layout
    const edgeColorsRef = useRef(new Map()); // Map<edgeKey, cssColor> for brush tool
    const nodeColorsRef = useRef(new Map()); // Map<nodeId, {fill, stroke}> imported from SVG edits
    const brushModeRef = useRef(brushMode);  // live refs to avoid stale closures
    brushModeRef.current = brushMode;
    const brushColorRef = useRef(brushColor);
    brushColorRef.current = brushColor;
    const textModeRef = useRef(textMode);
    textModeRef.current = textMode;
    const textVisibilityRef = useRef({ labels: showNodeLabels, subtitles: showNodeNames });
    textVisibilityRef.current = { labels: showNodeLabels, subtitles: showNodeNames };
    const darkRef = useRef(dark);
    darkRef.current = dark;
    const showGridRef = useRef(showGrid);
    showGridRef.current = showGrid;
    const gridSizeRef = useRef(gridSize);
    gridSizeRef.current = gridSize;
    const snapToGridRef = useRef(snapToGrid);
    snapToGridRef.current = snapToGrid;
    const nodeOpacityRef = useRef(new Map()); // Map<nodeId, number 0-1> per-node opacity
    const nodeOpacityGlobalRef = useRef(nodeOpacity);
    nodeOpacityGlobalRef.current = nodeOpacity;
    const [ctxMenuColorPicker, setCtxMenuColorPicker] = useState(null); // 'fill' | 'stroke' | null
    const [ctxMenuOpacity, setCtxMenuOpacity] = useState(null); // current opacity value for ctx menu slider
    const [showAlignMenu, setShowAlignMenu] = useState(false); // alignment submenu in ctx menu
    const undoStackRef = useRef([]); // undo stack
    const redoStackRef = useRef([]); // redo stack
    const nodeAvoidanceRef = useRef(nodeAvoidance);
    nodeAvoidanceRef.current = nodeAvoidance;
    const nodeScaleRef = useRef(nodeScale);
    nodeScaleRef.current = nodeScale;
    const skipGridForExportRef = useRef(false); // when true the draw function skips the grid (PNG export)
    const graphLinksRef = useRef([]);    // kept in sync with graph.links
    const curvedEdgesRef = useRef(curvedEdges);
    curvedEdgesRef.current = curvedEdges;

    const getTextItem = useCallback((id) => textItemsRef.current.find(item => item.id === id) || null, []);
    const publishTextSelection = useCallback((id) => {
      const item = id ? getTextItem(id) : null;
      onTextSelectionChange?.(item ? { ...item, position: item.position ? { ...item.position } : null, offset: item.offset ? { ...item.offset } : null } : null);
    }, [getTextItem, onTextSelectionChange]);
    const selectText = useCallback((id) => {
      setSelectedTextId(id);
      publishTextSelection(id);
    }, [publishTextSelection]);

    // Apply a spatial transform to all selected (pinned) non-locked nodes around their centroid
    const applyGroupTransform = useCallback((type) => {
      const pinned = pinnedNodesRef.current;
      if (!pinned.size) return;
      takeSnapshot();
      const nodeMap = new Map(nodesRef.current.map(n => [n.id, n]));
      const sel = [];
      pinned.forEach(id => { const n = nodeMap.get(id); if (n) sel.push(n); });
      if (!sel.length) return;
      const cx = sel.reduce((s, n) => s + n.x, 0) / sel.length;
      const cy = sel.reduce((s, n) => s + n.y, 0) / sel.length;
      sel.forEach(n => {
        const dx = n.x - cx, dy = n.y - cy;
        if      (type === 'flipH')    { n.x = cx - dx; }
        else if (type === 'flipV')    { n.y = cy - dy; }
        else if (type === 'rot90cw')  { n.x = cx + dy; n.y = cy - dx; }
        else if (type === 'rot90ccw') { n.x = cx - dy; n.y = cy + dx; }
        else if (type === 'rot180')   { n.x = cx - dx; n.y = cy - dy; }
        positionCacheRef.current[n.id] = { x: n.x, y: n.y, subCol: n._subCol, spacingScale: prevSpacingRef.current, manual: true };
      });
      drawRef.current?.(nodesRef.current);
      setCtxMenu(null);
    }, []);

    // Sync pinnedNodesRef → selectedNodes state so NodeInfoPanel re-renders
    const syncSelection = useCallback(() => {
      const nodes = nodesRef.current;
      const pinned = pinnedNodesRef.current;
      if (pinned.size === 0) { setSelectedNodes([]); return; }
      const nodeMap = new Map(nodes.map(n => [n.id, n]));
      const sel = [];
      pinned.forEach(id => { const n = nodeMap.get(id); if (n) sel.push(n); });
      setSelectedNodes(sel);
    }, []);

    /* ------------------------------------------------------------------ */
    /* Undo/Redo                                                          */
    /* ------------------------------------------------------------------ */
    const takeSnapshot = useCallback(() => {
      const snap = {
        positions: {},
        nodeColors: new Map(nodeColorsRef.current),
        nodeOpacities: new Map(nodeOpacityRef.current),
        annotations: JSON.parse(JSON.stringify(annotationsRef.current)),
        textItems: textItemsRef.current.map(item => ({
          ...item,
          position: item.position ? { ...item.position } : null,
          offset: item.offset ? { ...item.offset } : null,
        })),
      };
      nodesRef.current.forEach(n => {
        const cached = positionCacheRef.current[n.id];
        snap.positions[n.id] = { x: n.x, y: n.y, subCol: n._subCol, spacingScale: cached?.spacingScale, manual: Boolean(cached?.manual) };
      });
      undoStackRef.current.push(snap);
      if (undoStackRef.current.length > 50) undoStackRef.current.shift();
      redoStackRef.current = [];
    }, []);

    const restoreSnapshot = useCallback((snap) => {
      if (!snap) return;
      nodesRef.current.forEach(n => {
        const p = snap.positions[n.id];
        if (p) {
          n.x = p.x;
          n.y = p.y;
          positionCacheRef.current[n.id] = { x: p.x, y: p.y, subCol: p.subCol ?? n._subCol, spacingScale: p.spacingScale, manual: Boolean(p.manual) };
        }
      });
      nodeColorsRef.current = new Map(snap.nodeColors);
      nodeOpacityRef.current = new Map(snap.nodeOpacities);
      annotationsRef.current = JSON.parse(JSON.stringify(snap.annotations));
      textItemsRef.current = (snap.textItems || []).map(item => ({
        ...item,
        position: item.position ? { ...item.position } : null,
        offset: item.offset ? { ...item.offset } : null,
      }));
      selectText(null);
      drawRef.current?.(nodesRef.current);
    }, [selectText]);

    const undo = useCallback(() => {
      if (undoStackRef.current.length === 0) return;
      const currentSnap = {
        positions: {},
        nodeColors: new Map(nodeColorsRef.current),
        nodeOpacities: new Map(nodeOpacityRef.current),
        annotations: JSON.parse(JSON.stringify(annotationsRef.current)),
        textItems: textItemsRef.current.map(item => ({
          ...item,
          position: item.position ? { ...item.position } : null,
          offset: item.offset ? { ...item.offset } : null,
        })),
      };
      nodesRef.current.forEach(n => {
        const cached = positionCacheRef.current[n.id];
        currentSnap.positions[n.id] = { x: n.x, y: n.y, subCol: n._subCol, spacingScale: cached?.spacingScale, manual: Boolean(cached?.manual) };
      });
      redoStackRef.current.push(currentSnap);
      restoreSnapshot(undoStackRef.current.pop());
    }, [restoreSnapshot]);

    const redo = useCallback(() => {
      if (redoStackRef.current.length === 0) return;
      const currentSnap = {
        positions: {},
        nodeColors: new Map(nodeColorsRef.current),
        nodeOpacities: new Map(nodeOpacityRef.current),
        annotations: JSON.parse(JSON.stringify(annotationsRef.current)),
        textItems: textItemsRef.current.map(item => ({
          ...item,
          position: item.position ? { ...item.position } : null,
          offset: item.offset ? { ...item.offset } : null,
        })),
      };
      nodesRef.current.forEach(n => {
        const cached = positionCacheRef.current[n.id];
        currentSnap.positions[n.id] = { x: n.x, y: n.y, subCol: n._subCol, spacingScale: cached?.spacingScale, manual: Boolean(cached?.manual) };
      });
      undoStackRef.current.push(currentSnap);
      restoreSnapshot(redoStackRef.current.pop());
    }, [restoreSnapshot]);

    /* ------------------------------------------------------------------ */
    /* Alignment                                                          */
    /* ------------------------------------------------------------------ */
    const applyAlignment = useCallback((type) => {
      const pinned = pinnedNodesRef.current;
      if (pinned.size < 2) return;
      takeSnapshot();
      const nodeMap = new Map(nodesRef.current.map(n => [n.id, n]));
      const sel = [];
      pinned.forEach(id => { const n = nodeMap.get(id); if (n) sel.push(n); });
      if (sel.length < 2) return;

      const minX = Math.min(...sel.map(n => n.x));
      const maxX = Math.max(...sel.map(n => n.x));
      const minY = Math.min(...sel.map(n => n.y));
      const maxY = Math.max(...sel.map(n => n.y));
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;

      switch (type) {
        case 'alignLeft':   sel.forEach(n => { n.x = minX; }); break;
        case 'alignRight':  sel.forEach(n => { n.x = maxX; }); break;
        case 'alignTop':    sel.forEach(n => { n.y = minY; }); break;
        case 'alignBottom': sel.forEach(n => { n.y = maxY; }); break;
        case 'centerH':     sel.forEach(n => { n.x = cx; }); break;
        case 'centerV':     sel.forEach(n => { n.y = cy; }); break;
        case 'distributeH': {
          const sorted = [...sel].sort((a, b) => a.x - b.x);
          const gap = (maxX - minX) / (sorted.length - 1);
          sorted.forEach((n, i) => { n.x = minX + i * gap; });
          break;
        }
        case 'distributeV': {
          const sorted = [...sel].sort((a, b) => a.y - b.y);
          const gap = (maxY - minY) / (sorted.length - 1);
          sorted.forEach((n, i) => { n.y = minY + i * gap; });
          break;
        }
      }

      sel.forEach(n => { positionCacheRef.current[n.id] = { x: n.x, y: n.y, subCol: n._subCol, spacingScale: prevSpacingRef.current, manual: true }; });
      drawRef.current?.(nodesRef.current);
      setCtxMenu(null);
    }, [takeSnapshot]);

    /* ------------------------------------------------------------------ */
    /* Helpers                                                            */
    /* ------------------------------------------------------------------ */

    const computeHiddenNodes = useCallback(
      (nodes, links, roots) => {
        if (!roots || roots.size === 0) return new Set();

        const toHide = new Set();
        // O(1) lookup map instead of nodes.find()
        const nodeMap = new Map(nodes.map((n) => [n.id, n]));
        const adjacency = {};
        links.forEach((l) => {
          const sId = l.source?.id || l.source;
          const tId = l.target?.id || l.target;
          if (!adjacency[sId]) adjacency[sId] = [];
          if (!adjacency[tId]) adjacency[tId] = [];
          adjacency[sId].push(tId);
          adjacency[tId].push(sId);
        });

        const bfs = (startId, direction) => {
          /** direction: "upstream" | "downstream" */
          const queue = [startId];
          const visited = new Set([startId]);
          while (queue.length) {
            const cur = queue.shift();
            (adjacency[cur] || []).forEach((nbr) => {
              if (visited.has(nbr)) return;
              visited.add(nbr);

              const nbrNode = nodeMap.get(nbr);
              if (!nbrNode) return;

              // Continue only if direction matches relative position in reaction pair
              if (direction === "upstream") {
                // Stop traversing past product side
                if (nbrNode.id.endsWith("_p")) return;
              }
              if (direction === "downstream") {
                if (nbrNode.id.endsWith("_r")) return;
              }

              toHide.add(nbr);
              queue.push(nbr);
            });
          }
        };

        roots.forEach((rootId) => {
          const rootDir = rootId.endsWith("_r") ? "upstream" : "downstream";
          bfs(rootId, rootDir);
        });

        // Never hide the roots themselves
        roots.forEach((id) => toHide.delete(id));

        return toHide;
      },
      []
    );

    const [graph, setGraph] = useState({ nodes: [], links: [] });
    graphLinksRef.current = graph.links || [];

    // Compute degree map from current graph for the info panel
    const degreeMap = React.useMemo(() => {
      const m = new Map();
      (graph.links || []).forEach(l => {
        const s = l.source?.id || l.source;
        const t = l.target?.id || l.target;
        m.set(s, (m.get(s) || 0) + 1);
        m.set(t, (m.get(t) || 0) + 1);
      });
      return m;
    }, [graph]);

    // Deselect a single node from the info panel
    const handleDeselectNode = useCallback((nodeId) => {
      pinnedNodesRef.current.delete(nodeId);
      syncSelection();
      drawRef.current?.(nodesRef.current);
    }, [syncSelection]);

    /* ------------------------------------------------------------------ */
    /* Build/Update graph when raw data or generation changes              */
    /* ------------------------------------------------------------------ */
    const canonicalBands = useMemo(() => computeCanonicalBands(data), [data]);

    useEffect(() => {
      if (!Array.isArray(data)) return;
      const processed = processData(data, currentGeneration, minVisibleGeneration);
      setGraph(processed);
    }, [data, currentGeneration, minVisibleGeneration]);

    /* ── Fetch & render molecular structures when showStructures enabled ── */
    useEffect(() => {
      if (!showStructures || !graph.nodes || !graph.nodes.length) return;
      let cancelled = false;
      const abortCtrl = new AbortController();

      // Clear cache if theme changed so textures are re-rendered with correct colors
      const currentTheme = dark ? 'dark' : 'light';
      if (structTexThemeRef.current !== currentTheme) {
        structTexRef.current.clear();
        structTexThemeRef.current = currentTheme;
      }

      // Evict oldest entries if cache grows too large
      if (structTexRef.current.size > 500) structTexRef.current.clear();

      const compoundIds = graph.nodes
        .filter(n => n.type === 'compound')
        .map(n => n.id)
        .filter(id => /^[CZ]\d{5}$/.test(id));

      const needed = compoundIds.filter(id => !structTexRef.current.has(id));
      if (!needed.length) return;

      (async () => {
        try {
          const resp = await fetch(getApiUrl('smiles'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ compound_ids: needed }),
            signal: abortCtrl.signal,
          });
          if (!resp.ok || cancelled) return;
          const { smiles, mol, names } = await resp.json();
          if (cancelled) return;

          Object.assign(smilesDataRef.current, smiles || {});

          const drawer = new SmilesDrawer.Drawer({
            width: STRUCT_TEX, height: STRUCT_TEX,
            bondThickness: 3.5, bondLength: 32, shortBondLength: 0.85,
            bondSpacing: 9, fontSizeLarge: 14, fontSizeSmall: 6,
            padding: 30, compactDrawing: true,
            explicitHydrogens: false, terminalCarbons: false,
            themes: {
              dark:  { C:'#cbd5e1',O:'#ef4444',N:'#3b82f6',S:'#eab308',P:'#f97316',F:'#22c55e',CL:'#14b8a6',BR:'#d97706',I:'#8b5cf6',H:'#cbd5e1',BACKGROUND:'transparent' },
              light: { C:'#334155',O:'#dc2626',N:'#2563eb',S:'#ca8a04',P:'#ea580c',F:'#16a34a',CL:'#0d9488',BR:'#b45309',I:'#7c3aed',H:'#334155',BACKGROUND:'transparent' },
            },
          });
          const theme = dark ? 'dark' : 'light';

          for (const cid of needed) {
            if (cancelled) return;
            const smi = smiles?.[cid];
            if (!smi) continue;
            try {
              await new Promise((resolve, reject) => {
                SmilesDrawer.parse(smi, (tree) => {
                  const offscreen = document.createElement('canvas');
                  offscreen.width = STRUCT_TEX; offscreen.height = STRUCT_TEX;
                  drawer.draw(tree, offscreen, theme, false);
                  offscreen._aspect = 1;
                  structTexRef.current.set(cid, offscreen);
                  resolve();
                }, reject);
              });
            } catch (e) { /* fall through to MOL */ }
          }

          if (mol) {
            for (const [cid, molText] of Object.entries(mol)) {
              if (cancelled) return;
              if (structTexRef.current.has(cid) || !molText) continue;
              try {
                const parsed = _parseMol(molText);
                if (parsed.atoms.length > 0) {
                  const tex = _renderMol(parsed, STRUCT_TEX, dark);
                  if (tex) structTexRef.current.set(cid, tex);
                }
              } catch (e) { }
            }
          }

          if (names) {
            for (const [cid, name] of Object.entries(names)) {
              if (cancelled) return;
              if (structTexRef.current.has(cid)) continue;
              const tex = _renderNameTex(name, STRUCT_TEX, dark);
              if (tex) structTexRef.current.set(cid, tex);
            }
          }

          if (!cancelled) drawRef.current?.(nodesRef.current);
        } catch (e) {
          console.warn('[NEBULA] Structure fetch failed:', e);
        }
      })();

      return () => { cancelled = true; abortCtrl.abort(); };
    }, [graph.nodes, showStructures, dark]);

    /* ------------------------------------------------------------------ */
    /* Collapse logic                                                     */
    /* ------------------------------------------------------------------ */

    useEffect(() => {
      const hidden = computeHiddenNodes(graph.nodes, graph.links, collapsedRoots);
      setHiddenIds(hidden);
    }, [collapsedRoots, graph, computeHiddenNodes]);

    /* ------------------------------------------------------------------ */
    /* Force-simulation                                                   */
    /* ------------------------------------------------------------------ */

    const draw = useCallback((nodes) => {
      if (!canvasRef.current) return;
      const ctx = canvasRef.current.getContext("2d");
      if (!ctx) return;

      const { width: w, height: h } = canvasRef.current;
      // Clear with background color
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0); // reset
      if (bgColor) {
        ctx.fillStyle = bgColor;
        ctx.fillRect(0, 0, w, h);
      } else {
        ctx.clearRect(0, 0, w, h);
      }
      ctx.restore();

      ctx.save();
      const t = transformRef.current;
      ctx.translate(t.x, t.y);
      ctx.scale(t.k, t.k);

      // ── O(1) node lookup map for all link/overlay drawing ──
      const nodeMap = new Map(nodes.map((n) => [n.id, n]));

      // Read theme colors from CSS custom properties for canvas rendering
      const _cs = getComputedStyle(document.documentElement);
      const _rv = (v) => { const r = _cs.getPropertyValue(v).trim(); return r ? r.replace(/ /g, ',') : null; };
      const themeTextMuted = _rv('--text-muted') || (dark ? '148,163,184' : '100,116,139');
      const themeTextPrimary = _rv('--text-primary') || (dark ? '203,213,225' : '55,65,81');
      const themeBorderPrimary = _rv('--border-primary') || (dark ? '140,160,190' : '160,170,185');
      const themeBorderSecondary = _rv('--border-secondary') || (dark ? '148,163,184' : '100,116,139');
      const themeInfoColor = _rv('--info') || (dark ? '96,165,250' : '59,130,246');
      const themeBrandColor = _rv('--brand-primary') || (dark ? '196,181,253' : '139,92,246');

      // ── Visible bounds in world coords (for viewport culling) ──
      const CULL_MARGIN = 60; // px margin around viewport
      const viewMinX = (-t.x) / t.k - CULL_MARGIN;
      const viewMinY = (-t.y) / t.k - CULL_MARGIN;
      const viewMaxX = (-t.x + w) / t.k + CULL_MARGIN;
      const viewMaxY = (-t.y + h) / t.k + CULL_MARGIN;

      const inView = (x, y) =>
        x >= viewMinX && x <= viewMaxX && y >= viewMinY && y <= viewMaxY;

      /* ---------------------------------------------------------- */
      /* Grid overlay – batched into 2 draw calls                  */
      /* ---------------------------------------------------------- */
      if (showGrid && !skipGridForExportRef.current) {
        const gridSpacing = gridSize;
        const effectiveGridColor = gridColor
          ? gridColor + '18' // user color with ~10% opacity (hex alpha)
          : dark
            ? `rgba(${themeBorderSecondary},0.42)`
            : `rgba(${themeTextMuted},0.30)`;

        ctx.save();
        ctx.strokeStyle = effectiveGridColor;
        ctx.lineWidth = 1 / t.k;

        const startX = Math.floor(viewMinX / gridSpacing) * gridSpacing;
        const startY = Math.floor(viewMinY / gridSpacing) * gridSpacing;

        // Batch vertical lines
        ctx.beginPath();
        for (let x = startX; x <= viewMaxX; x += gridSpacing) {
          ctx.moveTo(x, viewMinY);
          ctx.lineTo(x, viewMaxY);
        }
        ctx.stroke();

        // Batch horizontal lines
        ctx.beginPath();
        for (let y = startY; y <= viewMaxY; y += gridSpacing) {
          ctx.moveTo(viewMinX, y);
          ctx.lineTo(viewMaxX, y);
        }
        ctx.stroke();
        ctx.restore();
      }

      /* ---------------------------------------------------------- */
      /* Generation column labels (no background stripes)           */
      /* ---------------------------------------------------------- */
      if (genMapRef.current.length > 0) {
        ctx.save();
        const colLabelColor = `rgba(${themeTextMuted},0.95)`;
        ctx.font = `bold ${13 / t.k}px "Inter", sans-serif`; // constant on-screen size
        ctx.textAlign = "center";
        ctx.textBaseline = "top";

        const scaledGap = SUB_COL_GAP * spacingScale;
        const scaledGenGap = GEN_GAP * spacingScale;
        const bandWidth = 4 * scaledGap + scaledGenGap;
        genMapRef.current.forEach(({ gen, idx }) => {
          // X center using compact index (skips empty generations)
          const bandX = idx * bandWidth;
          ctx.fillStyle = colLabelColor;
          const label = gen === 0 ? "Seed" : `Gen ${gen}`;
          ctx.fillText(label, bandX, viewMinY + CULL_MARGIN + 88 / t.k); // clear of the floating top bar
        });
        ctx.restore();
      }

      // Node size constants (used for edge clipping & node drawing) — scaled by nodeScale
      const R_COMPOUND = 16 * nodeScale;
      const EC_RX = 24 * nodeScale, EC_RY = 13 * nodeScale;
      const RECT_W = 40 * nodeScale, RECT_H = 22 * nodeScale, RECT_R = 4;

      textItemsRef.current = reconcileNodeText(textItemsRef.current, nodes, _compoundNameMap, (node) => ({
        hasStructure: showStructures && node.type === 'compound' && structTexRef.current.has(node.id),
        compoundRadius: R_COMPOUND,
        structureHeight: STRUCT_WORLD_H,
      }));

      // Compute point on node surface in direction (dx, dy) from center
      const surfacePoint = (node, dx, dy) => {
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d === 0) return { x: node.x, y: node.y };
        const ux = dx / d, uy = dy / d;
        let r;
        if (node.type === 'compound' && showStructures && structTexRef.current.has(node.id)) {
          // Rectangle intersection for structure image bounding box
          const tex = structTexRef.current.get(node.id);
          const hw = STRUCT_WORLD_H * (tex._aspect || 1) / 2 + 2;
          const hh = STRUCT_WORLD_H / 2 + 2;
          const tx = ux !== 0 ? hw / Math.abs(ux) : Infinity;
          const ty = uy !== 0 ? hh / Math.abs(uy) : Infinity;
          r = Math.min(tx, ty);
        } else if (node.type === 'compound') {
          r = R_COMPOUND;
        } else if (node.type === 'ec') {
          // Ellipse polar radius: r = rx*ry / sqrt((ry*cos)^2 + (rx*sin)^2)
          r = (EC_RX * EC_RY) / Math.sqrt((EC_RY * ux) ** 2 + (EC_RX * uy) ** 2);
        } else {
          // Rectangle: ray-box intersection
          const hw = RECT_W / 2, hh = RECT_H / 2;
          const tx = ux !== 0 ? hw / Math.abs(ux) : Infinity;
          const ty = uy !== 0 ? hh / Math.abs(uy) : Infinity;
          r = Math.min(tx, ty);
        }
        return { x: node.x + ux * r, y: node.y + uy * r };
      };

      /* ---------------------------------------------------------- */
      /* Path overlay – per node & edge highlight                   */
      /* ---------------------------------------------------------- */

      if (showOverlay) {
        // Highlight edges first (so nodes overlay edges)
        graph.links.forEach((l) => {
          if (!l.pairIndices || l.pairIndices.length === 0) return;
          const srcId = l.source?.id || l.source;
          const trgId = l.target?.id || l.target;
          if (hiddenIds.has(srcId) || hiddenIds.has(trgId)) return;
          const src = nodeMap.get(srcId);
          const trg = nodeMap.get(trgId);
          if (!src || !trg) return;
          if (!inView(src.x, src.y) && !inView(trg.x, trg.y)) return;

          l.pairIndices.forEach((pi) => {
            const col = pairColorMap[pi];
            if (!col) return;
            ctx.save();
            ctx.strokeStyle = col;
            ctx.lineWidth = Math.max(6 / t.k, 3);
            ctx.lineCap = "round";
            const odx = trg.x - src.x, ody = trg.y - src.y;
            const oSrc = surfacePoint(src, odx, ody);
            const oTrg = surfacePoint(trg, -odx, -ody);
            ctx.beginPath();
            ctx.moveTo(oSrc.x, oSrc.y);
            ctx.lineTo(oTrg.x, oTrg.y);
            ctx.stroke();
            ctx.restore();
          });
        });

        // Highlight nodes
        nodes.forEach((n) => {
          if (!n.pairIndices || n.pairIndices.length === 0) return;
          if (hiddenIds.has(n.id)) return;
          if (!inView(n.x, n.y)) return;

          n.pairIndices.forEach((pi) => {
            const col = pairColorMap[pi];
            if (!col) return;
            ctx.save();
            ctx.strokeStyle = col;
            ctx.lineWidth = Math.max(4 / t.k, 2);
            const pad = 3;
            switch (n.type) {
              case "compound":
                ctx.beginPath();
                ctx.arc(n.x, n.y, R_COMPOUND + pad, 0, Math.PI * 2);
                ctx.stroke();
                break;
              case "ec":
                ctx.beginPath();
                ctx.ellipse(n.x, n.y, EC_RX + pad, EC_RY + pad, 0, 0, Math.PI * 2);
                ctx.stroke();
                break;
              default: {
                const rx = n.x - RECT_W / 2 - pad;
                const ry = n.y - RECT_H / 2 - pad;
                const rw = RECT_W + pad * 2;
                const rh = RECT_H + pad * 2;
                ctx.beginPath();
                ctx.roundRect(rx, ry, rw, rh, RECT_R + 2);
                ctx.stroke();
                break;
              }
            }
            ctx.restore();
          });
        });
      }

      /* ---------------------------------------------------------- */
      /* Draw links – adaptive opacity, bezier curves, hover-aware */
      /* ---------------------------------------------------------- */

      // Build per-node link index for hover highlighting
      const linksByNode = new Map();
      const visibleEdges = [];
      // Pre-compute highlight set for viewport culling exception
      const _hovId = hoveredNodeRef.current;
      const _pinned = pinnedNodesRef.current;
      const _preHighlight = new Set(_pinned);
      if (_hovId != null && nodeMap.has(_hovId)) _preHighlight.add(_hovId);
      graph.links.forEach((l) => {
        const srcId = l.source?.id || l.source;
        const trgId = l.target?.id || l.target;
        if (hiddenIds.has(srcId) || hiddenIds.has(trgId)) return;
        const src = nodeMap.get(srcId);
        const trg = nodeMap.get(trgId);
        if (!src || !trg) return;
        // Always include edges connected to selected/hovered nodes
        const forceVisible = _preHighlight.has(srcId) || _preHighlight.has(trgId);
        if (!forceVisible && !inView(src.x, src.y) && !inView(trg.x, trg.y)) return;
        const idx = visibleEdges.length;
        visibleEdges.push({ src, trg, link: l });
        if (!linksByNode.has(srcId)) linksByNode.set(srcId, []);
        if (!linksByNode.has(trgId)) linksByNode.set(trgId, []);
        linksByNode.get(srcId).push(idx);
        linksByNode.get(trgId).push(idx);
      });

      const edgeCount = visibleEdges.length;
      const hovId = hoveredNodeRef.current;
      const pinned = pinnedNodesRef.current;

      // Highlighted set = union of hovered node + all pinned nodes
      const highlightIds = new Set(pinned);
      if (hovId != null && nodeMap.has(hovId)) highlightIds.add(hovId);
      const hasHighlight = highlightIds.size > 0;

      // Build set of edge indices connected to ANY highlighted node
      const highlightedEdgeSet = new Set();
      if (hasHighlight) {
        highlightIds.forEach((nid) => {
          (linksByNode.get(nid) || []).forEach((idx) => highlightedEdgeSet.add(idx));
        });
      }

      // Adaptive base opacity scaled by user edgeOpacity setting (0–1)
      const autoAlpha = edgeCount <= 50
        ? 0.35
        : edgeCount <= 500
          ? 0.35 - (edgeCount - 50) / 450 * 0.27
          : Math.max(0.03, 0.08 - (edgeCount - 500) / 3000 * 0.05);
      const baseAlpha = autoAlpha * (edgeOpacity * 2); // edgeOpacity 0.5 = default

      const dimAlpha = hasHighlight ? Math.min(baseAlpha * 0.25, 0.04) : baseAlpha;
      const brightAlpha = 0.85;

      ctx.lineCap = "round";

      // Draw dim edges first (batch), then bright highlighted edges on top
      for (let pass = 0; pass < 2; pass++) {
        visibleEdges.forEach(({ src, trg, link }, idx) => {
          const isBright = hasHighlight && highlightedEdgeSet.has(idx);
          if (pass === 0 && isBright) return;   // skip bright edges on dim pass
          if (pass === 1 && !isBright) return;  // skip dim edges on bright pass
          if (pass === 1 && !hasHighlight) return;

          const alpha = isBright ? brightAlpha : dimAlpha;
          const lType = link.type;

          // Edge color by type
          let r, g, b;
          if (lType && lType.startsWith("ec")) {
            r = dark ? 196 : 139; g = dark ? 181 : 92; b = dark ? 253 : 246;
          } else if (lType === "reaction") {
            r = dark ? 203 : 156; g = dark ? 213 : 163; b = dark ? 225 : 175;
          } else {
            r = dark ? 148 : 120; g = dark ? 163 : 140; b = dark ? 184 : 160;
          }

          // Custom brush color overrides type-based colour (style unchanged)
          const edgeKey = `${(link.source?.id || link.source)}--${(link.target?.id || link.target)}`;
          const customColor = edgeColorsRef.current.get(edgeKey);
          ctx.strokeStyle = customColor || `rgba(${r},${g},${b},${alpha})`;
          ctx.lineWidth = (isBright
            ? Math.max(1.5 / t.k, 1)
            : Math.max(0.6 / t.k, 0.4)) * edgeThickness;

          // Dash convention:  solid = substrate/product,  dashed = reaction,  dotted = EC
          if (lType && lType.startsWith("ec")) {
            ctx.setLineDash([2 / t.k, 3 / t.k]); // dotted
          } else if (lType === "reaction") {
            ctx.setLineDash([5 / t.k, 3 / t.k]); // dashed
          } else {
            ctx.setLineDash([]); // solid
          }

          const dx = trg.x - src.x;
          const dy = trg.y - src.y;
          const dist = Math.sqrt(dx * dx + dy * dy);

          ctx.beginPath();
          if (curvedEdges) {
            const curvature = Math.min(dist * 0.12, 30);
            const mx = (src.x + trg.x) / 2;
            const my = (src.y + trg.y) / 2;
            const nx = dist > 0 ? -dy / dist : 0;
            const ny = dist > 0 ? dx / dist : 0;
            const cpx = mx + nx * curvature;
            const cpy = my + ny * curvature;
            const s0 = surfacePoint(src, cpx - src.x, cpy - src.y);
            const s1 = surfacePoint(trg, cpx - trg.x, cpy - trg.y);
            ctx.moveTo(s0.x, s0.y);
            ctx.quadraticCurveTo(cpx, cpy, s1.x, s1.y);
          } else {
            const s0 = surfacePoint(src, dx, dy);
            const s1 = surfacePoint(trg, -dx, -dy);
            ctx.moveTo(s0.x, s0.y);
            ctx.lineTo(s1.x, s1.y);
          }
          ctx.stroke();
          ctx.setLineDash([]);
        });
      }

      /* ---------------------------------------------------------- */
      /* Draw nodes – compact, clean, hover-aware                  */
      /* ---------------------------------------------------------- */

      // Compute node degrees for 'degree' color mode
      const degreeMap = new Map();
      if (colorMode === 'degree') {
        graph.links.forEach((l) => {
          const sId = l.source?.id || l.source;
          const tId = l.target?.id || l.target;
          degreeMap.set(sId, (degreeMap.get(sId) || 0) + 1);
          degreeMap.set(tId, (degreeMap.get(tId) || 0) + 1);
        });
      }
      const maxDeg = degreeMap.size > 0 ? Math.max(1, ...degreeMap.values()) : 1;

      // Node coloring — respects colorMode setting + HSV global adjustments
      const MAX_BUCKET = 100;
      const _hsvAdj = (hueShift !== 0 || satScale !== 1 || valScale !== 1)
        ? { hueShift, satScale, valScale } : null;
      const nodeColor = (n) => {
        if (colorMode === 'type') {
          return getTypeColor(n.type, dark);
        }
        if (colorMode === 'degree') {
          const deg = degreeMap.get(n.id) || 0;
          const t = maxDeg > 0 ? Math.min(1, deg / maxDeg) : 0;
          return getSchemeColor('rainbow', t, dark, _hsvAdj, customPalette);
        }
        // Default: generation
        const gen = n.generation || 0;
        const bucket = maxGeneration > 0
          ? Math.round((gen / maxGeneration) * MAX_BUCKET)
          : 0;
        const t = bucket / MAX_BUCKET;
        return getSchemeColor('rainbow', t, dark, _hsvAdj, customPalette);
      };

      // (Node sizes defined above before edge drawing)

      nodes.forEach((n) => {
        if (hiddenIds.has(n.id)) return;
        if (!inView(n.x, n.y)) return;

        const isHighlighted = highlightIds.has(n.id);
        const _colorOverride = nodeColorsRef.current.get(n.id);
        const _baseColor = nodeColor(n);
        const fill = _colorOverride?.fill || _baseColor.fill;
        // If a stroke override is explicitly set use it; otherwise fall back to base border
        const stroke = _colorOverride?.stroke || _baseColor.stroke;
        // strokeDash: '' = solid, '5,3' = dashed, '1.5,3' = dotted, 'none' = no border
        const strokeDash = _colorOverride?.strokeDash ?? '';

        // Per-node opacity (custom per-node overrides global)
        const perNodeAlpha = nodeOpacityRef.current.get(n.id);
        const effectiveAlpha = perNodeAlpha !== undefined ? perNodeAlpha : nodeOpacity;
        ctx.globalAlpha = effectiveAlpha;

        // Structure texture for compound nodes
        const _structTex = (showStructures && n.type === 'compound')
          ? structTexRef.current.get(n.id) : null;
        const _sHalfH = STRUCT_WORLD_H / 2;
        const _sHalfW = _structTex ? STRUCT_WORLD_H * (_structTex._aspect || 1) / 2 : 0;

        // Highlighted node (hovered or pinned) gets a soft glow ring
        if (isHighlighted) {
          ctx.save();
          ctx.strokeStyle = `rgba(${themeInfoColor},0.55)`;
          ctx.lineWidth = 3;
          ctx.beginPath();
          if (_structTex) {
            ctx.roundRect(n.x - _sHalfW - 4, n.y - _sHalfH - 4, (_sHalfW + 4) * 2, (_sHalfH + 4) * 2, 6);
          } else if (n.type === "compound") ctx.arc(n.x, n.y, R_COMPOUND + 4, 0, Math.PI * 2);
          else if (n.type === "ec") ctx.ellipse(n.x, n.y, EC_RX + 4, EC_RY + 4, 0, 0, Math.PI * 2);
          else {
            const rx = n.x - RECT_W / 2 - 3, ry = n.y - RECT_H / 2 - 3;
            ctx.roundRect(rx, ry, RECT_W + 6, RECT_H + 6, RECT_R + 2);
          }
          ctx.stroke();
          ctx.restore();
        }

        ctx.fillStyle = fill;
        ctx.strokeStyle = stroke;

        // Apply border dash pattern (strokeDash: '' solid, '5,3' dashed, '1.5,3' dotted, 'none' no border)
        const _hasBorder = strokeDash !== 'none';
        if (_hasBorder && strokeDash) ctx.setLineDash(strokeDash.split(',').map(Number));
        else ctx.setLineDash([]);

        switch (n.type) {
          case "compound":
            if (_structTex) {
              ctx.drawImage(_structTex, n.x - _sHalfW, n.y - _sHalfH, _sHalfW * 2, STRUCT_WORLD_H);
            } else {
              ctx.lineWidth = 1.2;
              ctx.beginPath();
              ctx.arc(n.x, n.y, R_COMPOUND, 0, Math.PI * 2);
              ctx.fill();
              if (_hasBorder) ctx.stroke();
            }
            break;
          case "ec":
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.ellipse(n.x, n.y, EC_RX, EC_RY, 0, 0, Math.PI * 2);
            ctx.fill();
            if (_hasBorder) ctx.stroke();
            break;
          default: {
            ctx.lineWidth = collapsedRoots.has(n.id) ? 2.5 : 1.2;
            const rx = n.x - RECT_W / 2;
            const ry = n.y - RECT_H / 2;
            ctx.beginPath();
            ctx.roundRect(rx, ry, RECT_W, RECT_H, RECT_R);
            ctx.fill();
            if (_hasBorder) ctx.stroke();
            break;
          }
        }
        // Reset dash after each node
        ctx.setLineDash([]);
        // Locked node indicator: amber dashed ring
        if (lockedNodesRef.current.has(n.id)) {
          ctx.save();
          ctx.strokeStyle = 'rgba(251,191,36,0.9)';
          ctx.lineWidth = Math.max(1.5 / t.k, 0.8);
          ctx.setLineDash([3 / t.k, 2 / t.k]);
          ctx.beginPath();
          if (_structTex) {
            ctx.roundRect(n.x - _sHalfW - 5, n.y - _sHalfH - 5, (_sHalfW + 5) * 2, (_sHalfH + 5) * 2, 6);
          } else if (n.type === 'compound') ctx.arc(n.x, n.y, R_COMPOUND + 5, 0, Math.PI * 2);
          else if (n.type === 'ec') ctx.ellipse(n.x, n.y, EC_RX + 5, EC_RY + 5, 0, 0, Math.PI * 2);
          else ctx.roundRect(n.x - RECT_W / 2 - 4, n.y - RECT_H / 2 - 4, RECT_W + 8, RECT_H + 8, RECT_R + 2);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.restore();
        }
        ctx.globalAlpha = 1.0; // reset after each node
      });

      /* ---------------------------------------------------------- */
      /* Draw edge stoichiometry labels (only when weight > 1)     */
      /* ---------------------------------------------------------- */
      if (t.k >= 0.6) {
        const stoichSize = Math.max(4, Math.min(6, 5 / t.k * t.k)) * fontScale;
        ctx.save();
        ctx.font = `bold ${stoichSize}px "Inter", sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        visibleEdges.forEach(({ src, trg, link }) => {
          const s = link.stoichiometry;
          if (!s || s <= 1) return;
          if (link.type !== 'substrate' && link.type !== 'product') return;

          // Recompute bezier geometry (mirrors edge drawing above)
          const dx = trg.x - src.x;
          const dy = trg.y - src.y;
          const dist = Math.sqrt(dx * dx + dy * dy);
          const curvature = Math.min(dist * 0.12, 30);
          const mx = (src.x + trg.x) / 2;
          const my = (src.y + trg.y) / 2;
          const nx = dist > 0 ? -dy / dist : 0;
          const ny = dist > 0 ? dx / dist : 0;
          const cpx = mx + nx * curvature;
          const cpy = my + ny * curvature;
          const s0 = surfacePoint(src, cpx - src.x, cpy - src.y);
          const s1 = surfacePoint(trg, cpx - trg.x, cpy - trg.y);

          // Quadratic bezier midpoint at t = 0.5
          const lx = 0.25 * s0.x + 0.5 * cpx + 0.25 * s1.x;
          const ly = 0.25 * s0.y + 0.5 * cpy + 0.25 * s1.y;

          const label = s % 1 === 0 ? String(Math.round(s)) : s.toFixed(1);
          ctx.fillStyle = `rgba(${themeTextMuted},0.9)`;
          ctx.fillText(label, lx, ly);
        });
        ctx.restore();
      }

      /* ---------------------------------------------------------- */
      /* Editable text layer — labels, subtitles, and free text      */
      /* ---------------------------------------------------------- */
      drawCanvasText(ctx, textItemsRef.current, nodeMap, {
        transform: t,
        fontScale,
        selectedId: selectedTextId,
        layoutCache: textLayoutRef.current,
        showLabels: showNodeLabels,
        showSubtitles: showNodeNames,
        theme: { primary: themeTextPrimary, muted: themeTextMuted, accent: themeBrandColor },
        getLabelMaxWidth: (node) => {
          if (node.type === 'compound') {
            return Math.max(8, 2 * Math.sqrt(Math.max(1, R_COMPOUND * R_COMPOUND - 12)) - 5);
          }
          if (node.type === 'ec') {
            return Math.max(12, 2 * EC_RX * Math.sqrt(Math.max(0.25, 1 - (3.5 / EC_RY) ** 2)) - 8);
          }
          return Math.max(12, RECT_W - 8);
        },
      });

      /* ---------------------------------------------------------- */
      /* Draw non-text annotations retained from imported SVGs       */
      /* ---------------------------------------------------------- */
      if (annotationsRef.current.length > 0) {
        ctx.save();
        annotationsRef.current.forEach(a => {
          if (a.type !== 'line') return;
          ctx.strokeStyle = a.stroke || '#999';
          ctx.lineWidth = (a.strokeWidth || 2) / t.k * Math.min(t.k, 1);
          ctx.beginPath();
          ctx.moveTo(a.x1, a.y1);
          ctx.lineTo(a.x2, a.y2);
          ctx.stroke();
        });
        ctx.restore();
      }

      // Ctrl+drag selection box (world coords)
      if (selBoxRef.current) {
        const { x1, y1, x2, y2 } = selBoxRef.current;
        const selRx = Math.min(x1, x2), selRy = Math.min(y1, y2);
        const selRw = Math.abs(x2 - x1), selRh = Math.abs(y2 - y1);
        ctx.save();
        ctx.strokeStyle = `rgba(${themeInfoColor},0.85)`;
        ctx.fillStyle = `rgba(${themeInfoColor},0.08)`;
        ctx.lineWidth = 1.5 / t.k;
        ctx.setLineDash([5 / t.k, 3 / t.k]);
        ctx.beginPath();
        ctx.rect(selRx, selRy, selRw, selRh);
        ctx.fill();
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }

      ctx.restore();
    }, [dark, themeName, graph, hiddenIds, maxGeneration, collapsedRoots, showOverlay, pairColorMap, edgeOpacity, edgeThickness, spacingScale, nodeScale, fontScale, colorMode, colorScheme, customPalette, hueShift, satScale, valScale, bgColor, gridColor, showNodeLabels, showNodeNames, showStructures, curvedEdges, showGrid, gridSize, nodeOpacity, selectedTextId]);

    // Keep refs always pointing to the latest functions (fixes stale closure in event handlers)
    drawRef.current = draw;
    syncSelectionRef.current = syncSelection;

    // Prune stale hover/pinned state when graph changes (keep valid pins)
    useEffect(() => {
      hoveredNodeRef.current = null;
      const nodeIds = new Set(graph.nodes.map((n) => n.id));
      const pinned = pinnedNodesRef.current;
      for (const id of pinned) {
        if (!nodeIds.has(id)) pinned.delete(id);
      }
      syncSelection();
    }, [graph, syncSelection]);

    // Redraw when visual settings change (no re-layout, just repaint)
    useEffect(() => {
      if (nodesRef.current.length > 0) draw(nodesRef.current);
    }, [draw]);

    useEffect(() => {
      if (!graph.nodes.length) {
        nodesRef.current = [];
        genMapRef.current = [];
        drawRef.current?.([]);
        return;
      }

      const centerY = (typeof height === "string" ? parseInt(height) : height) / 2;

      // Deep copy nodes so we can mutate x/y without affecting state
      const nodesCopy = graph.nodes.map((n) => ({ ...n }));
      const linksCopy = graph.links.map((l) => ({ ...l }));

      // Remove hidden nodes
      const visibleNodes = nodesCopy.filter((n) => !hiddenIds.has(n.id));
      const visibleNodeIds = new Set(visibleNodes.map((n) => n.id));

      // Visible links corresponding to visible nodes
      const visibleLinks = linksCopy.filter((l) => {
        const sId = l.source?.id || l.source;
        const tId = l.target?.id || l.target;
        return visibleNodeIds.has(sId) && visibleNodeIds.has(tId);
      });

      // ── Detect genuinely new search vs re-filter (cofactor toggle) ──
      // Uses C-compound identity which is immune to Z/cofactor filtering.
      const currentSearchId = _computeSearchId(data);
      const isNewSearch = prevSearchIdRef.current !== '' && currentSearchId !== prevSearchIdRef.current;
      if (currentSearchId) prevSearchIdRef.current = currentSearchId;

      // On new search: clear everything for a fresh start
      if (isNewSearch) {
        positionCacheRef.current = {};
        importedPositionsRef.current.clear();
        annotationsRef.current = [];
        textItemsRef.current = [];
        selectText(null);
        needsFitRef.current = true;
      }
      prevDataRef.current = data;

      // Snapshot current positions into the persistent cache (preserving subCol/manual metadata)
      nodesRef.current.forEach((n) => {
        const prev = positionCacheRef.current[n.id];
        positionCacheRef.current[n.id] = {
          x: n.x,
          y: n.y,
          subCol: prev?.subCol ?? n._subCol,
          spacingScale: prev?.spacingScale ?? prevSpacingRef.current,
          manual: Boolean(prev?.manual),
        };
      });

      prevSpacingRef.current = spacingScale;

      // Static hierarchical layout: assigns canonical column X from full in-memory `data`
      // so scrubbing generation sliders or playing never collapses generations together.
      const layoutResult = applyHierarchicalLayout(
        visibleNodes,
        centerY,
        positionCacheRef.current,
        false,
        visibleLinks,
        spacingScale,
        importedPositionsRef.current.size > 0 ? importedPositionsRef.current : null,
        canonicalBands
      );
      genMapRef.current = layoutResult.genMap || [];

      // Update cache with final positions and column metadata
      visibleNodes.forEach((n) => {
        const prev = positionCacheRef.current[n.id];
        positionCacheRef.current[n.id] = {
          x: n.x,
          y: n.y,
          subCol: n._subCol,
          spacingScale,
          manual: Boolean(prev?.manual),
        };
      });

      // Store nodes for drawing and interaction
      nodesRef.current = visibleNodes;

      if (needsFitRef.current && visibleNodes.length > 0 && canvasRef.current && zoomRef.current) {
        needsFitRef.current = false;
        const canvas = canvasRef.current;
        const w = canvas.clientWidth || 800;
        const h = canvas.clientHeight || 600;
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        visibleNodes.forEach((n) => {
          minX = Math.min(minX, n.x);
          minY = Math.min(minY, n.y);
          maxX = Math.max(maxX, n.x);
          maxY = Math.max(maxY, n.y);
        });
        const pad = 60;
        minX -= pad; minY -= pad; maxX += pad; maxY += pad;
        const graphH = maxY - minY || 1;
        // Scale to fit vertically; let graph extend rightward naturally
        const scale = Math.min(h / graphH, 1.5);
        // Gen 0 at 5% from left edge, vertically centered
        const tx = w * 0.05 - minX * scale;
        const ty = (h - graphH * scale) / 2 - minY * scale;
        const t = d3.zoomIdentity.translate(tx, ty).scale(scale);
        transformRef.current = t;
        d3.select(canvas).call(zoomRef.current.transform, t);
      }

      // Draw immediately (no simulation ticks needed)
      drawRef.current?.(visibleNodes);

      return () => {
        if (rafIdRef.current) cancelAnimationFrame(rafIdRef.current);
      };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [graph, hiddenIds, currentGeneration, minVisibleGeneration, height, spacingScale, data, canonicalBands]);

    /* ------------------------------------------------------------------ */
    /* Canvas & Zoom                                                      */
    /* ------------------------------------------------------------------ */

    useEffect(() => {
      if (!canvasRef.current) return;
      const canvas = canvasRef.current;
      const context = canvas.getContext("2d", { alpha: true });

      const handleResize = () => {
        const w = isFullscreen ? window.innerWidth : containerRef.current?.clientWidth || 800;
        const h = isFullscreen
          ? window.innerHeight
          : typeof height === "string"
          ? parseInt(height)
          : height;
        canvas.width = w * window.devicePixelRatio;
        canvas.height = h * window.devicePixelRatio;
        canvas.style.width = `${w}px`;
        canvas.style.height = `${h}px`;
        context.setTransform(window.devicePixelRatio, 0, 0, window.devicePixelRatio, 0, 0);
        drawRef.current?.(nodesRef.current);
      };
      handleResize();
      window.addEventListener("resize", handleResize);

      const zoom = d3
        .zoom()
        .scaleExtent([0.01, 20])
        .filter((ev) => {
          if (ev.ctrlKey || ev.metaKey) return false; // ctrl/cmd reserved for selection box
          // D3 v7 fires 'pointerdown'; only hit-test on drag-start events
          if (ev.type !== 'mousedown' && ev.type !== 'pointerdown') return true;
          // Disable zoom if pointer is on a node (so we can drag it)
          const rect = canvas.getBoundingClientRect();
          const mx = (ev.clientX - rect.left - transformRef.current.x) / transformRef.current.k;
          const my = (ev.clientY - rect.top - transformRef.current.y) / transformRef.current.k;
          const hitNode = nodesRef.current.find((n) => {
            if (nodeDisplayRef.current && n.type === 'compound' && structTexRef.current.has(n.id)) {
              const tex = structTexRef.current.get(n.id);
              const hh = STRUCT_WORLD_H / 2;
              const hw = hh * (tex._aspect || 1);
              return Math.abs(mx - n.x) <= hw && Math.abs(my - n.y) <= hh;
            }
            const ns = nodeScaleRef.current;
            if (n.type === 'compound') {
              const r = 16 * ns + 4;
              return (mx - n.x) ** 2 + (my - n.y) ** 2 <= r * r;
            }
            if (n.type === 'ec') {
              const rx = 24 * ns + 4, ry = 13 * ns + 4;
              return ((mx - n.x) / rx) ** 2 + ((my - n.y) / ry) ** 2 <= 1;
            }
            return Math.abs(mx - n.x) <= 20 * ns + 4 && Math.abs(my - n.y) <= 11 * ns + 4;
          });
          const hitText = textModeRef.current && hitTestCanvasText(textItemsRef.current, textLayoutRef.current, mx, my, {
            showLabels: textVisibilityRef.current.labels,
            showSubtitles: textVisibilityRef.current.subtitles,
          });
          return !hitNode && !hitText; // text blocks panning only while Text mode is enabled
        })
        .on("zoom", (ev) => {
          transformRef.current = ev.transform;
          drawRef.current?.(nodesRef.current);
        });
      d3.select(canvas).call(zoom);
      zoomRef.current = zoom;

      return () => {
        window.removeEventListener("resize", handleResize);
        d3.select(canvas).on('.zoom', null);
      };
    }, [containerRef, height, isFullscreen]);

    /* ── Right-click / Ctrl+click (Mac): context menu ── */
    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const handler = (e) => {
        e.preventDefault();
        // Detect which node (if any) was right-clicked
        const rect = canvas.getBoundingClientRect();
        const mx = (e.clientX - rect.left - transformRef.current.x) / transformRef.current.k;
        const my = (e.clientY - rect.top - transformRef.current.y) / transformRef.current.k;
        const ns = nodeScaleRef.current;
        const hitR = 300 * ns * ns;
        let hitNode = null;
        for (let i = nodesRef.current.length - 1; i >= 0; i--) {
          const n = nodesRef.current[i];
          if (nodeDisplayRef.current && n.type === 'compound' && structTexRef.current.has(n.id)) {
            const tex = structTexRef.current.get(n.id);
            const hh = STRUCT_WORLD_H / 2;
            const hw = hh * (tex._aspect || 1);
            if (Math.abs(mx - n.x) <= hw && Math.abs(my - n.y) <= hh) { hitNode = n; break; }
          } else if ((mx - n.x) ** 2 + (my - n.y) ** 2 < hitR) { hitNode = n; break; }
        }
        // Show context menu if nodes are selected OR if a node was right-clicked
        if (pinnedNodesRef.current.size > 0 || hitNode) {
          setCtxMenu({ x: e.clientX, y: e.clientY, hitNode });
        }
      };
      canvas.addEventListener('contextmenu', handler);
      return () => canvas.removeEventListener('contextmenu', handler);
    }, []);

    /* ── Close context menu on outside click ── */
    useEffect(() => {
      if (!ctxMenu) return;
      const handler = () => {
        setCtxMenu(null);
        setCtxMenuColorPicker(null);
        setCtxMenuOpacity(null);
        setShowAlignMenu(false);
      };
      window.addEventListener('pointerdown', handler);
      return () => window.removeEventListener('pointerdown', handler);
    }, [ctxMenu]);

    /* ------------------------------------------------------------------ */
    /* Drawing                                                             */
    /* ------------------------------------------------------------------ */

    useEffect(() => {
      const down = (e) => {
        if (e.key === 'Control' || e.key === 'Meta') setCtrlHeld(true);

        // Skip all shortcuts when user is typing in an input/textarea
        const tag = e.target.tagName;
        const isTyping = tag === 'INPUT' || tag === 'TEXTAREA' || e.target.isContentEditable;
        if (isTyping) return;

        // Undo/Redo
        if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
        if ((e.ctrlKey || e.metaKey) && e.key === 'z' && e.shiftKey) { e.preventDefault(); redo(); }
        if ((e.ctrlKey || e.metaKey) && e.key === 'y') { e.preventDefault(); redo(); }
        if (selectedTextId && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
          const item = getTextItem(selectedTextId);
          if (item) {
            e.preventDefault();
            const amount = e.shiftKey ? 10 : 1;
            const dx = e.key === 'ArrowLeft' ? -amount : e.key === 'ArrowRight' ? amount : 0;
            const dy = e.key === 'ArrowUp' ? -amount : e.key === 'ArrowDown' ? amount : 0;
            takeSnapshot();
            if (item.anchor) {
              item.offset = { x: (item.offset?.x || 0) + dx, y: (item.offset?.y || 0) + dy };
              item.autoPosition = false;
            } else {
              item.position = { x: item.position.x + dx, y: item.position.y + dy };
            }
            publishTextSelection(item.id);
            drawRef.current?.(nodesRef.current);
            return;
          }
        }
        // Node text remains part of the graph; only free text boxes are deletable.
        if ((e.key === 'Delete' || e.key === 'Backspace') && selectedTextId) {
          const item = getTextItem(selectedTextId);
          if (item?.kind === TEXT_KINDS.TEXT_BOX) {
            takeSnapshot();
            textItemsRef.current = textItemsRef.current.filter(candidate => candidate.id !== item.id);
            selectText(null);
            drawRef.current?.(nodesRef.current);
          }
        }
        if (e.key === 'Escape') {
          if (textModeRef.current) { setTextMode?.(false); return; }
          if (selectedTextId) selectText(null);
        }
      };
      const up = (e) => {
        if (e.key === 'Control' || e.key === 'Meta') setCtrlHeld(false);
      };
      window.addEventListener('keydown', down);
      window.addEventListener('keyup', up);
      return () => {
        window.removeEventListener('keydown', down);
        window.removeEventListener('keyup', up);
      };
    }, [undo, redo, selectedTextId, takeSnapshot, getTextItem, selectText, setTextMode]);

    /* ------------------------------------------------------------------ */
    /* Pointer interaction – collapse, pin-highlight, drag, hover         */
    /* ------------------------------------------------------------------ */

    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;

      let dragging = null;
      let didDrag = false;
      let draggingText = null;

      const hitTestText = (mx, my) => hitTestCanvasText(textItemsRef.current, textLayoutRef.current, mx, my, {
        showLabels: textVisibilityRef.current.labels,
        showSubtitles: textVisibilityRef.current.subtitles,
      });

      const hitTest = (mx, my) => {
        const nodes = nodesRef.current;
        const ns = nodeScaleRef.current;
        for (let i = nodes.length - 1; i >= 0; i--) {
          const n = nodes[i];
          if (nodeDisplayRef.current && n.type === 'compound' && structTexRef.current.has(n.id)) {
            const tex = structTexRef.current.get(n.id);
            const hh = STRUCT_WORLD_H / 2;
            const hw = hh * (tex._aspect || 1);
            if (Math.abs(mx - n.x) <= hw && Math.abs(my - n.y) <= hh) return n;
          } else if (n.type === 'compound') {
            const r = 16 * ns + 4;
            if ((mx - n.x) ** 2 + (my - n.y) ** 2 <= r * r) return n;
          } else if (n.type === 'ec') {
            const rx = 24 * ns + 4, ry = 13 * ns + 4;
            if (((mx - n.x) / rx) ** 2 + ((my - n.y) / ry) ** 2 <= 1) return n;
          } else {
            if (Math.abs(mx - n.x) <= 20 * ns + 4 && Math.abs(my - n.y) <= 11 * ns + 4) return n;
          }
        }
        return null;
      };

      const worldCoords = (e) => {
        const rect = canvas.getBoundingClientRect();
        return {
          mx: (e.clientX - rect.left - transformRef.current.x) / transformRef.current.k,
          my: (e.clientY - rect.top - transformRef.current.y) / transformRef.current.k,
        };
      };

      // ── Pointer down ──
      const pointerdown = (e) => {
        // Middle click: toggle node lock
        if (e.button === 1) {
          e.preventDefault();
          const { mx, my } = worldCoords(e);
          const node = hitTest(mx, my);
          if (node) {
            const locked = lockedNodesRef.current;
            if (locked.has(node.id)) locked.delete(node.id);
            else locked.add(node.id);
            drawRef.current?.(nodesRef.current);
          }
          return;
        }
        if (e.button !== 0) return;

        const { mx, my } = worldCoords(e);
        const node = hitTest(mx, my);

        // Ctrl+drag (or Cmd+drag on Mac) on empty space = start selection box
        if ((e.ctrlKey || e.metaKey) && !node && !(textModeRef.current && hitTestText(mx, my))) {
          selBoxRef.current = { x1: mx, y1: my, x2: mx, y2: my };
          canvas.style.cursor = 'crosshair';
          return;
        }

        // Text claims the gesture only in Text mode; node labels otherwise never block node dragging.
        if (textModeRef.current) {
          const hitText = hitTestText(mx, my);
          if (hitText) {
            takeSnapshot();
            const position = resolveTextPosition(hitText, new Map(nodesRef.current.map(n => [n.id, n])));
            // Store id (not item reference) — reconcileNodeText replaces item objects on every draw
            draggingText = { id: hitText.id, offX: position.x - mx, offY: position.y - my };
            selectText(hitText.id);
            canvas.style.cursor = 'grabbing';
            return;
          }
        }

        if (node) {
          const pinned = pinnedNodesRef.current;
          if (pinned.has(node.id) && pinned.size > 1) {
            // Group drag: move all pinned non-locked nodes together
            takeSnapshot();
            const nodeMap = new Map(nodesRef.current.map(n => [n.id, n]));
            multiDragRef.current = [];
            pinned.forEach(id => {
              const n = nodeMap.get(id);
              if (n && !lockedNodesRef.current.has(id)) {
                multiDragRef.current.push({ node: n, offX: n.x - mx, offY: n.y - my });
              }
            });
            didDrag = false;
            canvas.style.cursor = 'grabbing';
          } else if (!lockedNodesRef.current.has(node.id)) {
            takeSnapshot();
            dragging = node;
            didDrag = false;
            canvas.style.cursor = 'grabbing';
          }
        }
      };

      // ── Pointer move ──
      const pointermove = (e) => {
        const { mx, my } = worldCoords(e);

        if (draggingText) {
          const { id, offX, offY } = draggingText;
          // Always look up by id — reconcileNodeText replaces item objects on every draw
          const item = textItemsRef.current.find(i => i.id === id);
          if (!item) { draggingText = null; return; }
          const x = mx + offX;
          const y = my + offY;
          if (item.anchor?.nodeId) {
            const anchor = nodesRef.current.find(node => node.id === item.anchor.nodeId);
            if (anchor) {
              item.offset = { x: x - anchor.x, y: y - anchor.y };
              item.autoPosition = false;
            }
          } else {
            item.position = { x, y };
          }
          didDrag = true;
          drawRef.current?.(nodesRef.current);
          return;
        }

        if (selBoxRef.current) {
          selBoxRef.current.x2 = mx;
          selBoxRef.current.y2 = my;
          drawRef.current?.(nodesRef.current);
          return;
        }

        if (multiDragRef.current) {
          multiDragRef.current.forEach(({ node, offX, offY }) => {
            node.x = mx + offX;
            node.y = my + offY;
          });
          didDrag = true;
          drawRef.current?.(nodesRef.current);
          return;
        }

        if (dragging) {
          dragging.x = mx;
          dragging.y = my;
          didDrag = true;
          drawRef.current?.(nodesRef.current);
          return;
        }

        // Hover detection + cursor
        const hit = hitTest(mx, my);
        const found = hit ? hit.id : null;
        if (found !== hoveredNodeRef.current) {
          hoveredNodeRef.current = found;
          drawRef.current?.(nodesRef.current);
        }
        const textHover = textModeRef.current ? hitTestText(mx, my) : null;
        if (textHover) {
          canvas.style.cursor = 'move';
        } else if (brushModeRef.current) {
          canvas.style.cursor = 'crosshair';
        } else if (found) {
          const isLocked = lockedNodesRef.current.has(found);
          canvas.style.cursor = isLocked ? 'not-allowed' : 'pointer';
        } else {
          canvas.style.cursor = 'grab';
        }
      };

      const pointerup = () => {
        if (draggingText) {
          const { item } = draggingText;
          draggingText = null;
          canvas.style.cursor = 'grab';
          publishTextSelection(item.id);
          drawRef.current?.(nodesRef.current);
          return;
        }

        // Finish selection box → add enclosed nodes to pinned set
        if (selBoxRef.current) {
          const { x1, y1, x2, y2 } = selBoxRef.current;
          const minX = Math.min(x1, x2), maxX = Math.max(x1, x2);
          const minY = Math.min(y1, y2), maxY = Math.max(y1, y2);
          if (maxX - minX > 4 || maxY - minY > 4) {
            nodesRef.current.forEach(n => {
              if (n.x >= minX && n.x <= maxX && n.y >= minY && n.y <= maxY) {
                pinnedNodesRef.current.add(n.id);
              }
            });
            syncSelectionRef.current?.();
          }
          selBoxRef.current = null;
          didDrag = true;
          canvas.style.cursor = 'grab';
          drawRef.current?.(nodesRef.current);
          return;
        }

        // Finish group drag
        if (multiDragRef.current) {
          multiDragRef.current.forEach(({ node }) => {
            if (snapToGridRef.current) {
              const gs = gridSizeRef.current;
              node.x = Math.round(node.x / gs) * gs;
              node.y = Math.round(node.y / gs) * gs;
            }
            positionCacheRef.current[node.id] = { x: node.x, y: node.y, subCol: node._subCol, spacingScale: prevSpacingRef.current, manual: true };
          });
          multiDragRef.current = null;
          didDrag = true;
          canvas.style.cursor = 'grab';
          drawRef.current?.(nodesRef.current);
          return;
        }

        if (dragging) {
          // Push dragged node clear of any overlapping nodes when node avoidance is enabled
          if (nodeAvoidanceRef.current) {
            const MIN_DIST = 88 * Math.max(1, nodeScaleRef.current);
            for (let pass = 0; pass < 10; pass++) {
              let overlapped = false;
              for (const other of nodesRef.current) {
                if (other === dragging) continue;
                const dx = dragging.x - other.x;
                const dy = dragging.y - other.y;
                const dist = Math.sqrt(dx * dx + dy * dy);
                if (dist < MIN_DIST) {
                  const push = (MIN_DIST - dist) + 1;
                  const nx = dist > 1e-6 ? dx / dist : 0;
                  const ny = dist > 1e-6 ? dy / dist : 1;
                  dragging.x += nx * push;
                  dragging.y += ny * push;
                  overlapped = true;
                }
              }
              if (!overlapped) break;
            }
          }
          // Snap to grid if enabled
          if (snapToGridRef.current) {
            const gs = gridSizeRef.current;
            dragging.x = Math.round(dragging.x / gs) * gs;
            dragging.y = Math.round(dragging.y / gs) * gs;
          }
          positionCacheRef.current[dragging.id] = { x: dragging.x, y: dragging.y, subCol: dragging._subCol, spacingScale: prevSpacingRef.current, manual: true };
          drawRef.current?.(nodesRef.current);
          dragging = null;
          canvas.style.cursor = 'grab';
        }
      };

      // Distance from point (px,py) to an edge (straight or quadratic bezier)
      const pointToEdgeDist = (px, py, src, trg, curved) => {
        const dx = trg.x - src.x, dy = trg.y - src.y;
        const len = Math.sqrt(dx * dx + dy * dy);
        if (curved && len > 0) {
          const curvature = Math.min(len * 0.12, 30);
          const emx = (src.x + trg.x) / 2, emy = (src.y + trg.y) / 2;
          const nx = -dy / len, ny = dx / len;
          const cpx = emx + nx * curvature, cpy = emy + ny * curvature;
          let best = Infinity;
          for (let i = 0; i <= 24; i++) {
            const tp = i / 24;
            const bx = (1-tp)*(1-tp)*src.x + 2*(1-tp)*tp*cpx + tp*tp*trg.x;
            const by = (1-tp)*(1-tp)*src.y + 2*(1-tp)*tp*cpy + tp*tp*trg.y;
            const d = Math.sqrt((px-bx)**2 + (py-by)**2);
            if (d < best) best = d;
          }
          return best;
        }
        if (len === 0) return Math.sqrt((px-src.x)**2 + (py-src.y)**2);
        const tp = Math.max(0, Math.min(1, ((px-src.x)*dx + (py-src.y)*dy) / (len*len)));
        return Math.sqrt((px-(src.x+tp*dx))**2 + (py-(src.y+tp*dy))**2);
      };

      // ── Click: Ctrl+click = collapse, plain/shift click = pin ──
      const handleClick = (evt) => {
        if (didDrag) { didDrag = false; return; }

        const { mx, my } = worldCoords(evt);
        const clickedText = textModeRef.current ? hitTestText(mx, my) : null;
        if (clickedText) {
          selectText(clickedText.id);
          return;
        }


        // Brush mode: click on node → colour ALL connected edges; click near edge → colour that edge
        if (brushModeRef.current) {
          const hitNode = hitTest(mx, my);
          if (hitNode) {
            // Color all edges connected to this node
            const links = graphLinksRef.current;
            links.forEach(l => {
              const sId = l.source?.id || l.source;
              const tId = l.target?.id || l.target;
              if (sId === hitNode.id || tId === hitNode.id) {
                edgeColorsRef.current.set(`${sId}--${tId}`, brushColorRef.current);
              }
            });
            drawRef.current?.(nodesRef.current);
            return;
          }
          // Fallback: colour the nearest edge
          const links = graphLinksRef.current;
          const nm = new Map(nodesRef.current.map(n => [n.id, n]));
          const HIT = 8; // world-unit threshold
          let bestDist = HIT, bestKey = null;
          links.forEach(l => {
            const sId = l.source?.id || l.source;
            const tId = l.target?.id || l.target;
            const src = nm.get(sId), trg = nm.get(tId);
            if (!src || !trg) return;
            const d = pointToEdgeDist(mx, my, src, trg, curvedEdgesRef.current);
            if (d < bestDist) { bestDist = d; bestKey = `${sId}--${tId}`; }
          });
          if (bestKey) {
            edgeColorsRef.current.set(bestKey, brushColorRef.current);
            drawRef.current?.(nodesRef.current);
          }
          return;
        }

        const hit = hitTest(mx, my);

        if ((evt.ctrlKey || evt.metaKey) && hit && /reaction-/.test(hit.type)) {
          setCollapsedRoots((prev) => {
            const newSet = new Set(prev);
            if (newSet.has(hit.id)) newSet.delete(hit.id);
            else newSet.add(hit.id);
            return newSet;
          });
          return;
        }

        if (evt.shiftKey && hit) {
          const pinned = pinnedNodesRef.current;
          if (pinned.has(hit.id)) pinned.delete(hit.id);
          else pinned.add(hit.id);
          drawRef.current?.(nodesRef.current);
          syncSelectionRef.current?.();
          return;
        }

        if (hit && !evt.ctrlKey) {
          const pinned = pinnedNodesRef.current;
          if (pinned.size === 1 && pinned.has(hit.id)) {
            pinned.clear();
          } else {
            pinned.clear();
            pinned.add(hit.id);
          }
          drawRef.current?.(nodesRef.current);
          syncSelectionRef.current?.();
          return;
        }

        if (!hit) {
          pinnedNodesRef.current.clear();
          selectText(null);
          drawRef.current?.(nodesRef.current);
          syncSelectionRef.current?.();
        }
      };

      canvas.addEventListener("pointerdown", pointerdown, { passive: false });
      canvas.addEventListener("click", handleClick);
      window.addEventListener("pointermove", pointermove);
      window.addEventListener("pointerup", pointerup);

      return () => {
        canvas.removeEventListener("pointerdown", pointerdown);
        canvas.removeEventListener("click", handleClick);
        window.removeEventListener("pointermove", pointermove);
        window.removeEventListener("pointerup", pointerup);
      };
    }, []);

    /* ------------------------------------------------------------------ */
    /* Imperative API – for ActionButtons etc.                             */
    /* ------------------------------------------------------------------ */

    useImperativeHandle(ref, () => ({
      addTextBox: () => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const t = transformRef.current;
        const x = (canvas.clientWidth / 2 - t.x) / t.k;
        const y = (canvas.clientHeight / 2 - t.y) / t.k;
        takeSnapshot();
        const item = createTextBox(x, y, { content: '', draft: true, fill: darkRef.current ? '#e2e8f0' : '#374151' });
        textItemsRef.current.push(item);
        selectText(item.id);
        drawRef.current?.(nodesRef.current);
      },
      // Live-preview: mutate item + redraw, no undo snapshot
      previewTextItem: (id, patch) => {
        const item = getTextItem(id);
        if (!item) return;
        Object.assign(item, patch);
        if (Object.prototype.hasOwnProperty.call(patch, 'content')) {
          item.contentEdited = true;
          item.draft = false;
        }
        drawRef.current?.(nodesRef.current);
      },
      // Commit: take undo snapshot (after previewing is done)
      commitTextItem: () => {
        takeSnapshot();
      },
      // Revert: restore to a saved state (Cancel action)
      revertTextItem: (id, savedState) => {
        const item = getTextItem(id);
        if (!item) return;
        const { id: _id, ...rest } = savedState;
        Object.assign(item, rest);
        drawRef.current?.(nodesRef.current);
      },
      // Read current canvas item state (used by index.jsx to capture post-save original)
      getTextItem: (id) => {
        const item = getTextItem(id);
        if (!item) return null;
        return {
          ...item,
          position: item.position ? { ...item.position } : null,
          offset: item.offset ? { ...item.offset } : null,
          anchor: item.anchor ? { ...item.anchor } : null,
        };
      },
      // Apply a style/content patch to all items matching a filter — takes undo snapshot
      applyAllText: (patch, filterFn) => {
        if (!patch || !Object.keys(patch).length) return;
        takeSnapshot();
        textItemsRef.current = textItemsRef.current.map(item => {
          if (!filterFn(item)) return item;
          const updated = { ...item, ...patch };
          if (Object.prototype.hasOwnProperty.call(patch, 'content')) updated.contentEdited = true;
          return updated;
        });
        drawRef.current?.(nodesRef.current);
      },
      updateTextItem: (id, patch) => {
        const item = getTextItem(id);
        if (!item) return;
        takeSnapshot();
        Object.assign(item, patch);
        if (Object.prototype.hasOwnProperty.call(patch, 'content')) {
          item.contentEdited = true;
          item.draft = false;
        }
        publishTextSelection(id);
        drawRef.current?.(nodesRef.current);
      },
      deleteTextItem: (id) => {
        const item = getTextItem(id);
        if (!item) return;
        takeSnapshot();
        if (item.kind === TEXT_KINDS.TEXT_BOX) {
          textItemsRef.current = textItemsRef.current.filter(candidate => candidate.id !== id);
        } else {
          item.visible = false;
        }
        selectText(null);
        drawRef.current?.(nodesRef.current);
      },
      zoomIn: () => {
        const canvasSel = d3.select(canvasRef.current);
        canvasSel.transition().call(zoomRef.current.scaleBy, 1.5);
      },
      zoomOut: () => {
        const canvasSel = d3.select(canvasRef.current);
        canvasSel.transition().call(zoomRef.current.scaleBy, 0.75);
      },
      resetView: () => {
        const canvas = canvasRef.current;
        if (!canvas || !zoomRef.current) return;
        const nodes = nodesRef.current;
        const w = canvas.clientWidth || 800;
        const h = canvas.clientHeight || 600;
        if (!nodes.length) {
          d3.select(canvas).transition().call(zoomRef.current.transform, d3.zoomIdentity);
          return;
        }
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        nodes.forEach((n) => {
          minX = Math.min(minX, n.x); minY = Math.min(minY, n.y);
          maxX = Math.max(maxX, n.x); maxY = Math.max(maxY, n.y);
        });
        const pad = 60;
        minX -= pad; minY -= pad; maxX += pad; maxY += pad;
        const graphH = maxY - minY || 1;
        const scale = Math.min(h / graphH, 1.5);
        const tx = w * 0.05 - minX * scale;
        const ty = (h - graphH * scale) / 2 - minY * scale;
        const t = d3.zoomIdentity.translate(tx, ty).scale(scale);
        d3.select(canvas).transition().duration(400).call(zoomRef.current.transform, t);
      },
      downloadSVG: () => {
        const nodes = nodesRef.current;
        if (!nodes.length) return;

        const visibleNodes = nodes.filter(n => !hiddenIds.has(n.id));
        const visibleLinks = graph.links.filter((l) => {
          const s = l.source?.id || l.source;
          const t = l.target?.id || l.target;
          return !hiddenIds.has(s) && !hiddenIds.has(t);
        });

        // Escape text for SVG (prevent broken markup from special chars)
        const esc = (s) => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');

        // Node size constants — match canvas dimensions 1:1 × user nodeScale
        const SV_RC  = 16 * nodeScale;
        const SV_ERX = 24 * nodeScale;
        const SV_ERY = 13 * nodeScale;
        const SV_RW  = 40 * nodeScale;
        const SV_RH  = 22 * nodeScale;

        // Surface-point helper (mirrors canvas surfacePoint)
        const svgSurface = (n, dx, dy) => {
          const d = Math.sqrt(dx * dx + dy * dy);
          if (d === 0) return { x: n.x, y: n.y };
          const ux = dx / d, uy = dy / d;
          let r;
          if (n.type === 'compound' && showStructures && structTexRef.current.has(n.id)) {
            const tex = structTexRef.current.get(n.id);
            const hw = STRUCT_WORLD_H * (tex._aspect || 1) / 2 + 2;
            const hh = STRUCT_WORLD_H / 2 + 2;
            const tx = ux !== 0 ? hw / Math.abs(ux) : Infinity;
            const ty = uy !== 0 ? hh / Math.abs(uy) : Infinity;
            r = Math.min(tx, ty);
          } else if (n.type === 'compound') {
            r = SV_RC;
          } else if (n.type === 'ec') {
            r = (SV_ERX * SV_ERY) / Math.sqrt((SV_ERY * ux) ** 2 + (SV_ERX * uy) ** 2);
          } else {
            const hw = SV_RW / 2, hh = SV_RH / 2;
            const tx = ux !== 0 ? hw / Math.abs(ux) : Infinity;
            const ty = uy !== 0 ? hh / Math.abs(uy) : Infinity;
            r = Math.min(tx, ty);
          }
          return { x: n.x + ux * r, y: n.y + uy * r };
        };

        // ── Colors: ALWAYS use light-mode for SVG export ──
        // Illustrator does not support rgba() CSS colors — they render as
        // black. Force isDark=false so getSchemeColor/getTypeColor produce
        // solid rgb() fills that every SVG editor handles correctly.
        const svgBrandHex  = '#8B5CF6';
        const svgBorderHex = '#9CA3AF';
        const svgTextHex   = '#374151';
        const svgMutedHex  = '#6B7280';

        // Node style — always light-mode for Illustrator compatibility
        // Respects colorMode setting (generation / type / degree)
        const SVG_MAX_BUCKET = 100;
        const svgDegreeMap = new Map();
        if (colorMode === 'degree') {
          visibleLinks.forEach(l => {
            const s = l.source?.id || l.source;
            const t = l.target?.id || l.target;
            svgDegreeMap.set(s, (svgDegreeMap.get(s) || 0) + 1);
            svgDegreeMap.set(t, (svgDegreeMap.get(t) || 0) + 1);
          });
        }
        const svgMaxDeg = svgDegreeMap.size > 0 ? Math.max(1, ...svgDegreeMap.values()) : 1;
        const _svgHsvAdj = (hueShift !== 0 || satScale !== 1 || valScale !== 1)
          ? { hueShift, satScale, valScale } : null;
        const getNodeStyle = (n) => {
          let base;
          if (colorMode === 'type') {
            base = getTypeColor(n.type, false);
          } else if (colorMode === 'degree') {
            const deg = svgDegreeMap.get(n.id) || 0;
            const t = svgMaxDeg > 0 ? Math.min(1, deg / svgMaxDeg) : 0;
            base = getSchemeColor('rainbow', t, false, _svgHsvAdj);
          } else {
            const gen = n.generation || 0;
            const t = maxGeneration > 0
              ? Math.round((gen / maxGeneration) * SVG_MAX_BUCKET) / SVG_MAX_BUCKET
              : 0;
            base = getSchemeColor('rainbow', t, false, _svgHsvAdj);
          }
          const override = nodeColorsRef.current.get(n.id);
          return override ? { fill: override.fill || base.fill, stroke: override.stroke || base.stroke } : base;
        };

        const svgNodeMap = new Map(nodes.map((n) => [n.id, n]));
        const exportTextItems = textItemsRef.current.filter(item =>
          item.visible && item.content &&
          (item.kind === TEXT_KINDS.TEXT_BOX ||
            (item.kind === TEXT_KINDS.NODE_LABEL && showNodeLabels) ||
            (item.kind === TEXT_KINDS.NODE_SUBTITLE && showNodeNames))
        );

        // ── Print-quality export constants ──
        const EXPORT_SCALE = 3;   // physical pixel multiplier (3× = ~300 DPI usable)
        const EXPORT_PAD   = 12;  // tight whitespace around graph (world units)

        // Determine tight bounds for every visible node, editable text item, and imported line.
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        visibleNodes.forEach((n) => {
          const hasTex = showStructures && n.type === 'compound' && structTexRef.current.has(n.id);
          const hw = hasTex ? STRUCT_WORLD_H / 2 : (n.type === 'compound' ? 16 : n.type === 'ec' ? 24 : 20);
          const hh = hasTex ? STRUCT_WORLD_H / 2 : (n.type === 'compound' ? 16 : n.type === 'ec' ? 14 : 12);
          minX = Math.min(minX, n.x - hw);
          minY = Math.min(minY, n.y - hh);
          maxX = Math.max(maxX, n.x + hw);
          maxY = Math.max(maxY, n.y + hh);
        });
        exportTextItems.forEach(item => {
          const pos = resolveTextPosition(item, svgNodeMap);
          const lines = item.content.split('\n');
          const width = Math.max(...lines.map(line => line.length * item.fontSize * 0.58), item.fontSize);
          const height = lines.length * item.fontSize * 1.28;
          const left = item.textAlign === 'center' ? pos.x - width / 2 : item.textAlign === 'right' ? pos.x - width : pos.x;
          minX = Math.min(minX, left - 4);
          minY = Math.min(minY, pos.y - item.fontSize - 4);
          maxX = Math.max(maxX, left + width + 4);
          maxY = Math.max(maxY, pos.y + height + 4);
        });
        if (genMapRef.current.length > 0) minY -= 18;
        annotationsRef.current.forEach(a => {
          if (a.type !== 'line') return;
          minX = Math.min(minX, a.x1, a.x2);
          minY = Math.min(minY, a.y1, a.y2);
          maxX = Math.max(maxX, a.x1, a.x2);
          maxY = Math.max(maxY, a.y1, a.y2);
        });
        minX -= EXPORT_PAD; minY -= EXPORT_PAD;
        maxX += EXPORT_PAD; maxY += EXPORT_PAD;
        const svgWidth = maxX - minX;
        const svgHeight = maxY - minY;

        // Edge opacity — mirrors canvas baseAlpha formula
        const svgEdgeCount = visibleLinks.length;
        const svgAutoAlpha = svgEdgeCount <= 50
          ? 0.35
          : svgEdgeCount <= 500
            ? 0.35 - (svgEdgeCount - 50) / 450 * 0.27
            : Math.max(0.03, 0.08 - (svgEdgeCount - 500) / 3000 * 0.05);
        const svgBaseAlpha = Math.min(1, svgAutoAlpha * (edgeOpacity * 2));

        const svgParts = [];
        // xmlns:xlink required for Illustrator compatibility with embedded images
        svgParts.push(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${svgWidth * EXPORT_SCALE}" height="${svgHeight * EXPORT_SCALE}" viewBox="${minX} ${minY} ${svgWidth} ${svgHeight}">`);

        // ── Background rect (matches canvas bgColor) ──
        if (bgColor) {
          svgParts.push(`<rect x="${minX}" y="${minY}" width="${svgWidth}" height="${svgHeight}" fill="${bgColor}"/>`);
        }

        // ── Generation column labels (mirrors canvas gen labels) ──
        if (genMapRef.current.length > 0) {
          const scaledGap = SUB_COL_GAP * spacingScale;
          const scaledGenGap = GEN_GAP * spacingScale;
          const bandWidth = 4 * scaledGap + scaledGenGap;
          svgParts.push('<g id="Generation_Labels">');
          genMapRef.current.forEach(({ gen, idx }) => {
            const bandX = idx * bandWidth;
            const label = gen === 0 ? 'Seed' : `Gen ${gen}`;
            svgParts.push(`<text x="${bandX}" y="${minY + EXPORT_PAD + 10}" text-anchor="middle" font-size="9" font-weight="bold" fill="${svgMutedHex}" opacity="0.72" font-family="Inter, Arial, sans-serif">${esc(label)}</text>`);
          });
          svgParts.push('</g>');
        }

        // ── Layer: Edges (grouped for Illustrator editability) ──
        svgParts.push('<g id="Edges" fill="none" stroke-linecap="round">');
        visibleLinks.forEach((l) => {
          const sId = l.source?.id || l.source;
          const tId = l.target?.id || l.target;
          const src = svgNodeMap.get(sId);
          const trg = svgNodeMap.get(tId);
          if (!src || !trg) return;

          const dx = trg.x - src.x, dy = trg.y - src.y;
          const dist = Math.sqrt(dx * dx + dy * dy);

          let dashAttr = '';
          if (l.type && l.type.startsWith('ec')) dashAttr = ' stroke-dasharray="2 4"';
          else if (l.type === 'reaction') dashAttr = ' stroke-dasharray="6 4"';

          const edgeSvgKey = `${sId}--${tId}`;
          const customStroke = edgeColorsRef.current.get(edgeSvgKey);
          const stroke = customStroke || ((l.type && l.type.startsWith('ec')) ? svgBrandHex : svgBorderHex);

          let pathD;
          let lx, ly;
          if (curvedEdges) {
            const curvature = Math.min(dist * 0.12, 30);
            const mx = (src.x + trg.x) / 2, my = (src.y + trg.y) / 2;
            const nx = dist > 0 ? -dy / dist : 0, ny = dist > 0 ? dx / dist : 0;
            const cpx = mx + nx * curvature, cpy = my + ny * curvature;
            const s0 = svgSurface(src, cpx - src.x, cpy - src.y);
            const s1 = svgSurface(trg, cpx - trg.x, cpy - trg.y);
            pathD = `M ${s0.x.toFixed(2)},${s0.y.toFixed(2)} Q ${cpx.toFixed(2)},${cpy.toFixed(2)} ${s1.x.toFixed(2)},${s1.y.toFixed(2)}`;
            lx = (0.25 * s0.x + 0.5 * cpx + 0.25 * s1.x).toFixed(2);
            ly = (0.25 * s0.y + 0.5 * cpy + 0.25 * s1.y).toFixed(2);
          } else {
            const s0 = svgSurface(src, dx, dy);
            const s1 = svgSurface(trg, -dx, -dy);
            pathD = `M ${s0.x.toFixed(2)},${s0.y.toFixed(2)} L ${s1.x.toFixed(2)},${s1.y.toFixed(2)}`;
            lx = ((s0.x + s1.x) / 2).toFixed(2);
            ly = ((s0.y + s1.y) / 2).toFixed(2);
          }
          // Bake opacity into the stroke color as an rgba() value for
          // maximum compatibility with Illustrator / Preview / MSWord.
          // Also provide stroke-opacity as a fallback for simpler parsers.
          const effectiveStroke = customStroke || stroke;
          // Convert hex (#RRGGBB) → rgba with baked-in alpha for Illustrator
          let strokeWithAlpha = effectiveStroke;
          if (!customStroke && effectiveStroke.startsWith('#') && effectiveStroke.length === 7) {
            const rr = parseInt(effectiveStroke.slice(1, 3), 16);
            const gg = parseInt(effectiveStroke.slice(3, 5), 16);
            const bb = parseInt(effectiveStroke.slice(5, 7), 16);
            // Blend with white background to get a solid color (Illustrator-safe)
            const blend = (c) => Math.round(c * svgBaseAlpha + 255 * (1 - svgBaseAlpha));
            strokeWithAlpha = `rgb(${blend(rr)},${blend(gg)},${blend(bb)})`;
          }
          const customColorAttr = customStroke ? ` data-custom-color="${customStroke}"` : '';
          svgParts.push(`<path d="${pathD}" stroke="${strokeWithAlpha}" stroke-width="1.5" data-edge-key="${edgeSvgKey}"${customColorAttr}${dashAttr}/>`);

          // Stoichiometry label — offset perpendicularly so it doesn't sit on the stroke
          if (l.stoichiometry && l.stoichiometry > 1 && (l.type === 'substrate' || l.type === 'product')) {
            const sLabel = l.stoichiometry % 1 === 0 ? String(Math.round(l.stoichiometry)) : l.stoichiometry.toFixed(1);
            const perpOff = 6;
            const plx = dist > 0 ? +lx + (-dy / dist) * perpOff : +lx;
            const ply = dist > 0 ? +ly + ( dx / dist) * perpOff : +ly;
            svgParts.push(`<text x="${plx.toFixed(2)}" y="${ply.toFixed(2)}" text-anchor="middle" dominant-baseline="middle" font-size="7" font-weight="bold" fill="${svgMutedHex}" font-family="Arial, Helvetica, sans-serif">${esc(sLabel)}</text>`);
          }
        });
        svgParts.push('</g>');

        // ── Layer: Nodes — grouped by generation, then by node id ──
        // Mirrors the Map viewer's nesting: Nodes > Generation_N > nodeId
        // Each node group contains its shape + label together for easy
        // selection/coloring/moving in Illustrator.
        const nodesByGen = new Map();
        visibleNodes.forEach(n => {
          const gen = n.generation || 0;
          if (!nodesByGen.has(gen)) nodesByGen.set(gen, []);
          nodesByGen.get(gen).push(n);
        });
        const sortedGens = Array.from(nodesByGen.keys()).sort((a, b) => a - b);

        svgParts.push('<g id="Nodes">');
        for (const gen of sortedGens) {
          svgParts.push(`<g id="Generation_${gen}">`);
          for (const n of nodesByGen.get(gen)) {
            const { fill, stroke } = getNodeStyle(n);
            const svgNodeOpacity = nodeOpacityRef.current.get(n.id);
            const svgEffectiveOpacity = svgNodeOpacity !== undefined ? svgNodeOpacity : nodeOpacity;
            const opacityAttr = svgEffectiveOpacity < 1 ? ` opacity="${svgEffectiveOpacity.toFixed(2)}"` : '';
            svgParts.push(`<g id="${safeId(n.id)}"${opacityAttr}>`);

            const structTex = (showStructures && n.type === 'compound')
              ? structTexRef.current.get(n.id) : null;

            // Border style from per-node override
            const _svgOverride = nodeColorsRef.current.get(n.id);
            const _svgStrokeDash = _svgOverride?.strokeDash ?? '';
            const _svgHasBorder = _svgStrokeDash !== 'none';
            const _svgDashAttr = (_svgHasBorder && _svgStrokeDash) ? ` stroke-dasharray="${_svgStrokeDash}"` : '';
            const _svgStrokeAttr = _svgHasBorder ? ` stroke="${stroke}" stroke-width="2"${_svgDashAttr}` : ' stroke="none"';

            if (structTex) {
              const sW = STRUCT_WORLD_H * (structTex._aspect || 1);
              const sH = STRUCT_WORLD_H;
              const dataUrl = structTex.toDataURL('image/png');
              svgParts.push(`<image xlink:href="${dataUrl}" x="${(n.x - sW / 2).toFixed(2)}" y="${(n.y - sH / 2).toFixed(2)}" width="${sW.toFixed(2)}" height="${sH.toFixed(2)}" preserveAspectRatio="xMidYMid meet"/>`);
            } else if (n.type === 'compound') {
              svgParts.push(`<circle cx="${n.x}" cy="${n.y}" r="${SV_RC.toFixed(2)}" fill="${fill}"${_svgStrokeAttr}/>`);
            } else if (n.type === 'ec') {
              svgParts.push(`<ellipse cx="${n.x}" cy="${n.y}" rx="${SV_ERX.toFixed(2)}" ry="${SV_ERY.toFixed(2)}" fill="${fill}"${_svgStrokeAttr}/>`);
            } else {
              svgParts.push(`<rect x="${(n.x - SV_RW / 2).toFixed(2)}" y="${(n.y - SV_RH / 2).toFixed(2)}" width="${SV_RW.toFixed(2)}" height="${SV_RH.toFixed(2)}" rx="3" fill="${fill}"${_svgStrokeAttr}/>`);
            }

            // Keep editable node text inside its node group for Illustrator layers.
            exportTextItems
              .filter(item => item.anchor?.nodeId === n.id)
              .forEach(item => svgParts.push(textItemToSvg(
                item,
                resolveTextPosition(item, svgNodeMap),
                item.kind === TEXT_KINDS.NODE_SUBTITLE ? svgMutedHex : svgTextHex,
              )));
            svgParts.push('</g>');
          }
          svgParts.push('</g>');
        }
        svgParts.push('</g>');

        // ── Layer: Free text boxes — real, editable SVG text ──
        const textBoxes = exportTextItems.filter(item => item.kind === TEXT_KINDS.TEXT_BOX);
        if (textBoxes.length > 0) {
          svgParts.push('<g id="Text_Boxes">');
          textBoxes.forEach(item => svgParts.push(textItemToSvg(item, resolveTextPosition(item, svgNodeMap), svgTextHex)));
          svgParts.push('</g>');
        }

        // ── Imported non-text annotations ──
        const lineAnnots = annotationsRef.current.filter(a => a.type === 'line');
        if (lineAnnots.length > 0) {
          svgParts.push('<g id="Line_Annotations">');
          lineAnnots.forEach(a => {
            svgParts.push(`<line x1="${a.x1.toFixed(2)}" y1="${a.y1.toFixed(2)}" x2="${a.x2.toFixed(2)}" y2="${a.y2.toFixed(2)}" stroke="${a.stroke || '#999'}" stroke-width="${a.strokeWidth || 2}"/>`);
          });
          svgParts.push('</g>');
        }

        // ── NEBULA session metadata — hidden nodes & collapsed subtrees ──
        // Stored in an invisible group so re-importing the SVG restores the
        // exact same visibility state without relying on node presence alone.
        const hiddenNodesList = [...hiddenIds].join(',');
        const collapsedList   = [...collapsedRoots].join(',');
        if (hiddenNodesList || collapsedList) {
          svgParts.push(
            `<g id="NEBULA_META" display="none"` +
            (hiddenNodesList ? ` data-nebula-hidden="${hiddenNodesList}"` : '') +
            (collapsedList   ? ` data-nebula-collapsed="${collapsedList}"` : '') +
            `/>`
          );
        }

        svgParts.push('</svg>');

        const blob = new Blob(svgParts, { type: 'image/svg+xml;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'metabolic-network.svg';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
      },
      resetLayout: () => {
        const centerY = (typeof height === "string" ? parseInt(height) : height) / 2;
        positionCacheRef.current = {};
        importedPositionsRef.current.clear();
        annotationsRef.current = [];
        const nodes = nodesRef.current;
        // Clear existing positions so the layout function assigns fresh canonical column positions
        nodes.forEach((n) => { n.x = undefined; n.y = undefined; n.fx = undefined; n.fy = undefined; });
        const result = applyHierarchicalLayout(nodes, centerY, {}, false, graph.links, spacingScale, null, canonicalBands);
        genMapRef.current = result.genMap || [];
        nodes.forEach((n) => { positionCacheRef.current[n.id] = { x: n.x, y: n.y, subCol: n._subCol, spacingScale, manual: false }; });
        draw(nodes);
      },
      resetSpiral: () => {
        const centerY = (typeof height === "string" ? parseInt(height) : height) / 2;
        positionCacheRef.current = {};
        importedPositionsRef.current.clear();
        annotationsRef.current = [];
        const nodes = nodesRef.current;
        // Clear existing positions so the layout function assigns fresh canonical column positions
        nodes.forEach((n) => { n.x = undefined; n.y = undefined; n.fx = undefined; n.fy = undefined; });
        const result = applyHierarchicalLayout(nodes, centerY, {}, false, graph.links, spacingScale, null, canonicalBands);
        genMapRef.current = result.genMap || [];
        nodes.forEach((n) => { positionCacheRef.current[n.id] = { x: n.x, y: n.y, subCol: n._subCol, spacingScale, manual: false }; });
        draw(nodes);
      },
      /**
       * Return a map of nodeId -> { x, y } capturing current positions.
       */
      getNodePositions: () => {
        const nodes = nodesRef.current;
        const positions = {};
        nodes.forEach((n) => {
          positions[n.id] = { x: n.x, y: n.y };
        });
        return positions;
      },
      /**
       * Restore node positions from a previously captured map.
       * The map should have the shape { nodeId: { x, y } }
       */
      setNodePositions: (positions) => {
        if (!positions) return;
        const nodes = nodesRef.current;
        nodes.forEach((n) => {
          const pos = positions[n.id];
          if (pos) {
            n.x = pos.x;
            n.y = pos.y;
            n.fx = pos.x;
            n.fy = pos.y;
            positionCacheRef.current[n.id] = { x: pos.x, y: pos.y, subCol: n._subCol, spacingScale, manual: true };
          }
        });
        // Redraw canvas with updated positions
        draw(nodes);
      },
      /**
       * One-shot force simulation: runs to convergence then stops.
       *
       * Forces (by priority):
       *  1. Hard exclusion zone — each node has a circle of empty space
       *     matching its rendered size that nothing can penetrate.
       *  2. Same generation  → gentle attract
       *  3. Diff generation  → gentle repel
       *  4. Same node type   → gentle attract
       *  5. Diff node type   → gentle repel
       *  6. Edge tension     → spring pull along edges
       */
      tightenEdges: () => {
        const nodes = nodesRef.current;
        if (!nodes.length) return;

        /* ── Node exclusion radii: ~2.6× rendered size ── */
        const nodeRadius = (n) => {
          if (n.type === 'compound') return 42;
          if (n.type === 'ec')       return 60;
          return 56;
        };

        /* ── Tunables ── */
        const GEN_ATTRACT    = 0.0008;  // same-generation pull  (very gentle)
        const GEN_REPEL      = 0.0012;  // diff-generation push  (very gentle)
        const TYPE_ATTRACT   = 0.0004;  // same-type pull
        const TYPE_REPEL     = 0.0006;  // diff-type push
        const EDGE_TENSION   = 0.04;    // spring along edges
        const INTERACT_RANGE = 250;     // max range for gen/type forces
        const DAMPING        = 0.80;    // velocity damping per tick
        const MAX_ITERS      = 500;
        const CONVERGE       = 0.15;    // stop when max disp < this

        /* ── Adjacency ── */
        const edgeList = [];
        const nodeMap = new Map(nodes.map(n => [n.id, n]));
        (graph.links || []).forEach(l => {
          const sId = l.source?.id || l.source;
          const tId = l.target?.id || l.target;
          if (nodeMap.has(sId) && nodeMap.has(tId)) edgeList.push([sId, tId]);
        });

        const visible = nodes.filter(n => !hiddenIds.has(n.id));
        const N = visible.length;
        if (N === 0) return;

        /* ── Pre-compute radii ── */
        const radii = visible.map(n => nodeRadius(n));

        /* ── Index maps for fast lookup ── */
        const idxOf = new Map();
        visible.forEach((n, i) => idxOf.set(n.id, i));

        /* ── Velocity buffers ── */
        const vx = new Float64Array(N);
        const vy = new Float64Array(N);

        /* ── Normalise node type ── */
        const ntype = (n) => {
          if (n.type === 'reaction-in' || n.type === 'reaction-out') return 'reaction';
          return n.type || 'unknown';
        };

        for (let iter = 0; iter < MAX_ITERS; iter++) {
          const fx = new Float64Array(N);
          const fy = new Float64Array(N);

          /* Pairwise forces */
          for (let i = 0; i < N; i++) {
            const ni = visible[i];
            const ri = radii[i];
            for (let j = i + 1; j < N; j++) {
              const nj = visible[j];
              const rj = radii[j];
              const ex = ni.x - nj.x;
              const ey = ni.y - nj.y;
              const d2 = ex * ex + ey * ey;
              const dist = Math.sqrt(d2) || 0.1;
              const ux = ex / dist;
              const uy = ey / dist;

              /* 1) HARD exclusion — sum of radii is the minimum allowed distance */
              const minDist = ri + rj;
              if (dist < minDist) {
                // Very strong push: proportional to overlap depth
                const overlap = minDist - dist;
                const pushF = overlap * 2.0;   // strong multiplier
                fx[i] += ux * pushF;  fy[i] += uy * pushF;
                fx[j] -= ux * pushF;  fy[j] -= uy * pushF;
              }

              if (dist > INTERACT_RANGE) continue;

              /* 2-5) Soft generation & type forces */
              let force = 0;

              const sameGen = ni.generation === nj.generation;
              if (sameGen) {
                force -= GEN_ATTRACT * dist;
              } else {
                force += (GEN_REPEL * minDist * minDist) / (d2 + 1);
              }

              const sameType = ntype(ni) === ntype(nj);
              if (sameType) {
                force -= TYPE_ATTRACT * dist;
              } else {
                force += (TYPE_REPEL * minDist * minDist) / (d2 + 1);
              }

              fx[i] += ux * force;  fy[i] += uy * force;
              fx[j] -= ux * force;  fy[j] -= uy * force;
            }
          }

          /* 6) Edge tension — spring pull */
          edgeList.forEach(([sId, tId]) => {
            const si = idxOf.get(sId);
            const ti = idxOf.get(tId);
            if (si === undefined || ti === undefined) return;
            const ns = visible[si], nt = visible[ti];
            const ex = nt.x - ns.x;
            const ey = nt.y - ns.y;
            const dist = Math.sqrt(ex * ex + ey * ey) || 0.1;
            // Only pull if beyond the sum of radii (don't fight exclusion)
            const minE = radii[si] + radii[ti];
            if (dist > minE) {
              const pull = (dist - minE) * EDGE_TENSION / dist;
              fx[si] += ex * pull;  fy[si] += ey * pull;
              fx[ti] -= ex * pull;  fy[ti] -= ey * pull;
            }
          });

          /* Apply forces → velocity → position */
          let maxDisp = 0;
          for (let i = 0; i < N; i++) {
            vx[i] = (vx[i] + fx[i]) * DAMPING;
            vy[i] = (vy[i] + fy[i]) * DAMPING;
            const disp = Math.sqrt(vx[i] * vx[i] + vy[i] * vy[i]);
            const maxStep = 6;
            if (disp > maxStep) {
              vx[i] *= maxStep / disp;
              vy[i] *= maxStep / disp;
            }
            visible[i].x += vx[i];
            visible[i].y += vy[i];
            if (disp > maxDisp) maxDisp = disp;
          }

          if (maxDisp < CONVERGE) break;
        }

        /* Post-pass: resolve any remaining overlaps deterministically */
        for (let pass = 0; pass < 50; pass++) {
          let anyOverlap = false;
          for (let i = 0; i < N; i++) {
            for (let j = i + 1; j < N; j++) {
              const ni = visible[i], nj = visible[j];
              const ex = ni.x - nj.x;
              const ey = ni.y - nj.y;
              const dist = Math.sqrt(ex * ex + ey * ey) || 0.1;
              const minD = radii[i] + radii[j];
              if (dist < minD) {
                anyOverlap = true;
                const push = (minD - dist) / 2 + 0.5;
                const ux = ex / dist;
                const uy = ey / dist;
                ni.x += ux * push;  ni.y += uy * push;
                nj.x -= ux * push;  nj.y -= uy * push;
              }
            }
          }
          if (!anyOverlap) break;
        }

        // Persist & redraw
        visible.forEach(n => { positionCacheRef.current[n.id] = { x: n.x, y: n.y, subCol: n._subCol, spacingScale, manual: true }; });
        draw(nodes);
      },
      /**
       * Rotate all visible nodes around the canvas centre by a given angle (radians, CCW).
       */
      rotateGraph: (angleRad) => {
        const nodes = nodesRef.current;
        if (!nodes.length) return;
        const cx = (containerRef.current?.clientWidth || 800) / 2;
        const cy = (typeof height === 'string' ? parseInt(height) : height) / 2;
        nodes.forEach((n) => {
          const dx = n.x - cx;
          const dy = n.y - cy;
          const rX = dx * Math.cos(angleRad) - dy * Math.sin(angleRad) + cx;
          const rY = dx * Math.sin(angleRad) + dy * Math.cos(angleRad) + cy;
          n.x = rX;
          n.y = rY;
          if (n.fx !== undefined) {
            n.fx = rX;
            n.fy = rY;
          }
        });
        draw(nodes);
      },
      /**
       * Apply positions/colors/labels extracted from an imported SVG.
       *
       * The current session graph is always the source of truth: only nodes
       * that exist in this session are touched, and only the attributes a
       * matching SVG entry actually provides are applied. Anything in the
       * SVG that doesn't correspond to a session node is ignored.
       *
       * byId:    Map<safeNodeId, entry> — preferred match (survives Illustrator
       *          edits since it doesn't depend on visible label text)
       * byLabel: Map<label, entry[]>    — fallback match for older exports or
       *          SVGs where ids were stripped; arrays handle duplicate labels
       *          (e.g. reaction _in/_out pairs)
       *
       * A color/label is only recorded as a "custom" override if it differs
       * from what this node's default would be — otherwise re-importing an
       * untouched export would permanently lock colors to the light-mode
       * export palette.
       */
      importLayout: (byId, byLabel) => {
        const nodes = nodesRef.current;
        if (!nodes.length) return;

        // Persist ALL imported positions so nodes that become visible later
        // (e.g. advancing generations) use the imported positions instead of
        // computing fresh ones. Keyed by safeId(nodeId).
        if (byId) {
          byId.forEach((entry, sid) => {
            if (entry.pos) importedPositionsRef.current.set(sid, { x: entry.pos.x, y: entry.pos.y });
          });
        }
        if (byLabel) {
          byLabel.forEach((entries) => {
            entries.forEach(entry => {
              // byLabel entries don't have node ids, but their positions are
              // saved in positionCacheRef when matched in passes 1-3 below.
            });
          });
        }

        const getLabel = (n) => {
          let label = n.label ?? n.id;
          if (/reaction-/.test(n.type)) label = label.split('_')[0];
          return label;
        };

        const applyEntry = (n, entry) => {
          if (!entry) return;
          if (entry.pos) {
            n.x = entry.pos.x; n.y = entry.pos.y;
            positionCacheRef.current[n.id] = { x: entry.pos.x, y: entry.pos.y, subCol: n._subCol, spacingScale, manual: true };
          }
          // Always apply imported colors — respect whatever the user set in Illustrator
          if (entry.fill || entry.stroke) {
            nodeColorsRef.current.set(n.id, {
              fill: entry.fill || undefined,
              stroke: entry.stroke || undefined,
            });
          }
          // Apply an Illustrator-edited node label to the canonical text record.
          if (entry.label) {
            const labelItem = textItemsRef.current.find(item => item.id === nodeTextId(n.id, TEXT_KINDS.NODE_LABEL));
            if (labelItem && entry.label !== getLabel(n)) {
              labelItem.content = entry.label;
              labelItem.contentEdited = true;
            }
          }
        };

        // Mutable queues so duplicate labels (reaction pairs) each get their own slot
        const labelQueue = {};
        if (byLabel) byLabel.forEach((entries, lbl) => { labelQueue[lbl] = [...entries]; });

        const placed = new Set();

        // Pass 1 – match by group id (robust to text edits made in Illustrator)
        nodes.forEach(n => {
          const entry = byId?.get(safeId(n.id));
          if (entry) {
            applyEntry(n, entry);
            placed.add(n.id);
          }
        });

        // Pass 2 – fall back to label matching for anything not matched by id
        nodes.forEach(n => {
          if (placed.has(n.id)) return;
          const lbl = getLabel(n);
          if (labelQueue[lbl] && labelQueue[lbl].length > 0) {
            const entry = labelQueue[lbl].shift();
            applyEntry(n, entry);
            placed.add(n.id);
          }
        });

        // Pass 3 – place still-unmatched nodes near connected neighbours (iterative until stable)
        const nodeMap = new Map(nodes.map(n => [n.id, n]));
        const unmatched = nodes.filter(n => !placed.has(n.id));
        let progress = true;
        while (progress && unmatched.length > 0) {
          progress = false;
          for (let i = unmatched.length - 1; i >= 0; i--) {
            const n = unmatched[i];
            const neighbors = [];
            (graph.links || []).forEach(l => {
              const s = l.source?.id || l.source;
              const t = l.target?.id || l.target;
              const otherId = s === n.id ? t : t === n.id ? s : null;
              if (otherId && placed.has(otherId)) {
                const nb = nodeMap.get(otherId);
                if (nb) neighbors.push(nb);
              }
            });
            if (neighbors.length > 0) {
              const cx = neighbors.reduce((s, nb) => s + nb.x, 0) / neighbors.length;
              const cy = neighbors.reduce((s, nb) => s + nb.y, 0) / neighbors.length;
              const angle = (i * 2.399) % (2 * Math.PI); // golden-angle spread
              const dist = 50 + (i % 3) * 20;
              n.x = cx + Math.cos(angle) * dist;
              n.y = cy + Math.sin(angle) * dist;
              positionCacheRef.current[n.id] = { x: n.x, y: n.y, subCol: n._subCol, spacingScale, manual: true };
              placed.add(n.id);
              unmatched.splice(i, 1);
              progress = true;
            }
          }
        }

        drawRef.current?.(nodesRef.current);

        // Re-fit the viewport — imported positions can easily land outside
        // the current pan/zoom, which otherwise looks like "nothing happened".
        const canvas = canvasRef.current;
        if (canvas && zoomRef.current && nodes.length) {
          const w = canvas.clientWidth || 800;
          const h = canvas.clientHeight || 600;
          let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
          nodes.forEach((n) => {
            minX = Math.min(minX, n.x); minY = Math.min(minY, n.y);
            maxX = Math.max(maxX, n.x); maxY = Math.max(maxY, n.y);
          });
          const pad = 60;
          minX -= pad; minY -= pad; maxX += pad; maxY += pad;
          const graphH = maxY - minY || 1;
          const scale = Math.min(h / graphH, 1.5);
          const tx = w * 0.05 - minX * scale;
          const ty = (h - graphH * scale) / 2 - minY * scale;
          const t = d3.zoomIdentity.translate(tx, ty).scale(scale);
          d3.select(canvas).transition().duration(400).call(zoomRef.current.transform, t);
        }
      },
      downloadPNG: () => {
        const nodes = nodesRef.current;
        if (!nodes.length) return;
        const srcCanvas = canvasRef.current;
        if (!srcCanvas) return;

        const visibleNodes = nodes.filter(n => !hiddenIds.has(n.id));
        if (!visibleNodes.length) return;

        // ── Compute tight world-coord bounds of all visible nodes ──
        const ns = nodeScaleRef.current;
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        visibleNodes.forEach(n => {
          const hw = (n.type === 'compound' ? 12 : n.type === 'ec' ? 18 : 15) * ns;
          const hh = (n.type === 'compound' ? 12 : n.type === 'ec' ? 10 : 9) * ns;
          minX = Math.min(minX, n.x - hw);
          minY = Math.min(minY, n.y - hh);
          maxX = Math.max(maxX, n.x + hw);
          maxY = Math.max(maxY, n.y + hh);
        });
        const PAD = 40;
        minX -= PAD; minY -= PAD; maxX += PAD; maxY += PAD;
        const graphW = maxX - minX;
        const graphH = maxY - minY;

        // ── Canvas display dimensions (CSS pixels) ──
        const cssW = srcCanvas.clientWidth || 800;
        const cssH = srcCanvas.clientHeight || 600;

        // ── Scale to fit the entire graph in the canvas, maintaining aspect ratio ──
        const fitScale = Math.min(cssW / graphW, cssH / graphH);
        const fitTX = (cssW - graphW * fitScale) / 2 - minX * fitScale;
        const fitTY = (cssH - graphH * fitScale) / 2 - minY * fitScale;
        const fitTransform = d3.zoomIdentity.translate(fitTX, fitTY).scale(fitScale);

        // ── Temporarily redirect draw: no grid, fit-all transform ──
        const savedTransform = transformRef.current;
        skipGridForExportRef.current = true;
        transformRef.current = fitTransform;

        // Synchronous redraw to the main canvas (DPR-correct because the canvas
        // already has width = cssW * devicePixelRatio)
        drawRef.current?.(nodesRef.current);

        // ── Capture and restore ──
        srcCanvas.toBlob((blob) => {
          // Restore the original view before the async callback runs user code
          skipGridForExportRef.current = false;
          transformRef.current = savedTransform;
          drawRef.current?.(nodesRef.current);

          if (!blob) return;
          const url = URL.createObjectURL(blob);
          const link = document.createElement('a');
          link.href = url;
          link.download = 'metabolic-network.png';
          document.body.appendChild(link);
          link.click();
          document.body.removeChild(link);
          URL.revokeObjectURL(url);
        }, 'image/png');
      },
      clearEdgeColors: () => {
        edgeColorsRef.current.clear();
        drawRef.current?.(nodesRef.current);
      },
      // Restore hidden / collapsed state from an imported SVG
      applyHiddenState: ({ hiddenNodes = [], collapsedNodes = [] } = {}) => {
        if (hiddenNodes.length) setHiddenIds(new Set(hiddenNodes));
        if (collapsedNodes.length) setCollapsedRoots(new Set(collapsedNodes));
      },
      redraw: () => {
        drawRef.current?.(nodesRef.current);
      },
      clearNodeColors: () => {
        nodeColorsRef.current.clear();
        drawRef.current?.(nodesRef.current);
      },
      importAnnotations: (annotations) => {
        annotationsRef.current = (annotations || []).filter(a => a.type === 'line');
        drawRef.current?.(nodesRef.current);
      },
      importTextItems: (items) => {
        textItemsRef.current = (items || []).map(item => ({
          ...item,
          position: item.position ? { ...item.position } : null,
          offset: item.offset ? { ...item.offset } : null,
        }));
        selectText(null);
        drawRef.current?.(nodesRef.current);
      },
      importEdgeColors: (colorMap) => {
        // Build a lookup from the graph's actual edges for fuzzy matching
        // (SVG labels may lack _in/_out suffixes on reactions)
        const graphEdgeKeys = new Set();
        (graph.links || []).forEach(l => {
          const s = l.source?.id || l.source;
          const t = l.target?.id || l.target;
          graphEdgeKeys.add(`${s}--${t}`);
        });

        Object.entries(colorMap).forEach(([key, color]) => {
          // Direct match
          if (graphEdgeKeys.has(key)) {
            edgeColorsRef.current.set(key, color);
            return;
          }
          // Try fuzzy: SVG label "R11098" matches graph ids "R11098_in" or "R11098_out"
          const [srcLabel, trgLabel] = key.split('--');
          if (!srcLabel || !trgLabel) return;
          for (const gKey of graphEdgeKeys) {
            const [gs, gt] = gKey.split('--');
            const sMatch = gs === srcLabel || gs.startsWith(srcLabel + '_');
            const tMatch = gt === trgLabel || gt.startsWith(trgLabel + '_');
            const sMatchR = gs === trgLabel || gs.startsWith(trgLabel + '_');
            const tMatchR = gt === srcLabel || gt.startsWith(srcLabel + '_');
            if ((sMatch && tMatch) || (sMatchR && tMatchR)) {
              edgeColorsRef.current.set(gKey, color);
            }
          }
        });
        drawRef.current?.(nodesRef.current);
      },
    }));

    /* ------------------------------------------------------------------ */
    /* Render                                                              */
    /* ------------------------------------------------------------------ */

    // Cleanup texture cache and refs on unmount to prevent memory leaks
    useEffect(() => {
      return () => {
        structTexRef.current.clear();
        smilesDataRef.current = {};
        positionCacheRef.current = {};
        if (rafIdRef.current) cancelAnimationFrame(rafIdRef.current);
      };
    }, []);

    const GROUP_ACTIONS = [
      { type: 'flipH',    label: 'Flip Horizontal', icon: '↔' },
      { type: 'flipV',    label: 'Flip Vertical',   icon: '↕' },
      { type: 'rot90cw',  label: 'Rotate 90° CW',   icon: '↻' },
      { type: 'rot90ccw', label: 'Rotate 90° CCW',  icon: '↺' },
      { type: 'rot180',   label: 'Rotate 180°',     icon: '⟳' },
    ];

    // Toggle collapse for a reaction node (hide/show subtree)
    const handleCollapseNode = useCallback((nodeId) => {
      setCollapsedRoots(prev => {
        const newSet = new Set(prev);
        if (newSet.has(nodeId)) newSet.delete(nodeId);
        else newSet.add(nodeId);
        return newSet;
      });
      setCtxMenu(null);
    }, []);

    // Hide a specific node
    const handleHideNode = useCallback((nodeId) => {
      setHiddenIds(prev => {
        const newSet = new Set(prev);
        newSet.add(nodeId);
        return newSet;
      });
      pinnedNodesRef.current.delete(nodeId);
      syncSelection();
      drawRef.current?.(nodesRef.current);
      setCtxMenu(null);
    }, [syncSelection]);

    // Show all hidden nodes
    const handleShowAll = useCallback(() => {
      setHiddenIds(new Set());
      setCollapsedRoots(new Set());
      drawRef.current?.(nodesRef.current);
      setCtxMenu(null);
    }, []);

    return (
      <div className="relative w-full h-full">
        <canvas
          ref={canvasRef}
          style={{ width: "100%", height: "100%", cursor: 'grab' }}
        />

        <NodeInfoPanel
          selectedNodes={selectedNodes}
          degreeMap={degreeMap}
          onDeselectNode={handleDeselectNode}
          onQuickSearch={onQuickSearch}
          onOpenProteinViewer={(ecId) => setProteinDialogEc(ecId)}
        />
        {ctxMenu && (
          <div
            className="fixed z-50 min-w-[200px] max-w-[320px] rounded-xl border border-brd/50 bg-surface-overlay/95 backdrop-blur-xl shadow-2xl py-1 text-xs"
            style={{ left: ctxMenu.x, top: ctxMenu.y }}
            onPointerDown={e => e.stopPropagation()}
          >
            {/* Context header */}
            <div className="px-3 py-1.5 text-[10px] font-semibold text-content-muted uppercase tracking-wide border-b border-brd/40">
              {selectedNodes.length > 0
                ? `${selectedNodes.length} node${selectedNodes.length !== 1 ? 's' : ''} selected`
                : ctxMenu.hitNode
                  ? (ctxMenu.hitNode.label || ctxMenu.hitNode.id)
                  : 'Context Menu'}
            </div>

            {/* ── Styling actions (color, opacity, label) ── */}
            {ctxMenu.hitNode && (
              <>
                {/* ── Fill color ── */}
                <button
                  onClick={() => setCtxMenuColorPicker(prev => prev === 'fill' ? null : 'fill')}
                  className="w-full text-left px-3 py-1.5 text-content hover:bg-surface-inset transition-colors flex items-center gap-2"
                >
                  <span className="w-3 h-3 rounded-full border border-brd/50" style={{
                    backgroundColor: nodeColorsRef.current.get(ctxMenu.hitNode.id)?.fill || '#888'
                  }} />
                  Fill color…
                </button>
                {ctxMenuColorPicker === 'fill' && (
                  <div className="px-2 pb-1">
                    <EmbeddedColorPicker
                      color={nodeColorsRef.current.get(ctxMenu.hitNode.id)?.fill || '#888888'}
                      onChange={(c) => {
                        takeSnapshot();
                        const targets = selectedNodes.length > 0 ? selectedNodes.map(n => n.id) : [ctxMenu.hitNode.id];
                        targets.forEach(id => {
                          // Only override fill — leave stroke/border unchanged so the border stays visible
                          const existing = nodeColorsRef.current.get(id) || {};
                          nodeColorsRef.current.set(id, { ...existing, fill: c });
                        });
                        drawRef.current?.(nodesRef.current);
                      }}
                      onOk={() => setCtxMenuColorPicker(null)}
                      onCancel={() => setCtxMenuColorPicker(null)}
                    />
                  </div>
                )}

                {/* ── Border color ── */}
                <button
                  onClick={() => setCtxMenuColorPicker(prev => prev === 'stroke' ? null : 'stroke')}
                  className="w-full text-left px-3 py-1.5 text-content hover:bg-surface-inset transition-colors flex items-center gap-2"
                >
                  <span className="w-3 h-3 rounded-sm border-2" style={{
                    borderColor: nodeColorsRef.current.get(ctxMenu.hitNode.id)?.stroke || '#9CA3AF',
                    backgroundColor: 'transparent',
                  }} />
                  Border color…
                </button>
                {ctxMenuColorPicker === 'stroke' && (
                  <div className="px-2 pb-1">
                    <EmbeddedColorPicker
                      color={nodeColorsRef.current.get(ctxMenu.hitNode.id)?.stroke || '#9CA3AF'}
                      onChange={(c) => {
                        takeSnapshot();
                        const targets = selectedNodes.length > 0 ? selectedNodes.map(n => n.id) : [ctxMenu.hitNode.id];
                        targets.forEach(id => {
                          const existing = nodeColorsRef.current.get(id) || {};
                          nodeColorsRef.current.set(id, { ...existing, stroke: c });
                        });
                        drawRef.current?.(nodesRef.current);
                      }}
                      onOk={() => setCtxMenuColorPicker(null)}
                      onCancel={() => setCtxMenuColorPicker(null)}
                    />
                  </div>
                )}

                {/* ── Border style ── */}
                <div className="px-3 py-1.5">
                  <p className="text-[10px] text-content-muted mb-1">Border style</p>
                  <div className="flex gap-1">
                    {[
                      { key: '',        label: '—', title: 'Solid' },
                      { key: '5,3',     label: '╌', title: 'Dashed' },
                      { key: '1.5,3',   label: '⋯', title: 'Dotted' },
                      { key: 'none',    label: '✕', title: 'No border' },
                    ].map(({ key, label, title }) => {
                      const current = nodeColorsRef.current.get(ctxMenu.hitNode.id)?.strokeDash ?? '';
                      const active = current === key;
                      return (
                        <button key={key} title={title}
                          onClick={() => {
                            takeSnapshot();
                            const targets = selectedNodes.length > 0 ? selectedNodes.map(n => n.id) : [ctxMenu.hitNode.id];
                            targets.forEach(id => {
                              const existing = nodeColorsRef.current.get(id) || {};
                              nodeColorsRef.current.set(id, { ...existing, strokeDash: key });
                            });
                            drawRef.current?.(nodesRef.current);
                          }}
                          className={`flex-1 rounded py-0.5 text-[11px] font-mono border transition-colors ${
                            active ? 'border-brand/50 bg-brand/10 text-brand' : 'border-brd/40 text-content-secondary hover:bg-surface-inset'
                          }`}>
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {nodeColorsRef.current.has(ctxMenu.hitNode.id) && ctxMenuColorPicker === null && (
                  <button
                    onClick={() => {
                      takeSnapshot();
                      const targets = selectedNodes.length > 0 ? selectedNodes.map(n => n.id) : [ctxMenu.hitNode.id];
                      targets.forEach(id => nodeColorsRef.current.delete(id));
                      drawRef.current?.(nodesRef.current);
                      setCtxMenu(null);
                    }}
                    className="w-full text-left px-3 py-1 text-content-secondary hover:bg-surface-inset transition-colors flex items-center gap-2 text-[10px]"
                  >
                    Reset colors & border
                  </button>
                )}

                {/* Opacity slider */}
                <div className="px-3 py-1.5 flex items-center gap-2">
                  <span className="text-content-secondary text-[10px] w-12 flex-shrink-0">Opacity</span>
                  <input
                    type="range"
                    min="0" max="100" step="5"
                    value={Math.round((ctxMenuOpacity ?? (nodeOpacityRef.current.get(ctxMenu.hitNode.id) ?? nodeOpacity)) * 100)}
                    onChange={(e) => {
                      const val = parseInt(e.target.value) / 100;
                      setCtxMenuOpacity(val);
                      const targets = selectedNodes.length > 0
                        ? selectedNodes.map(n => n.id)
                        : [ctxMenu.hitNode.id];
                      targets.forEach(id => {
                        if (val >= 0.99) nodeOpacityRef.current.delete(id);
                        else nodeOpacityRef.current.set(id, val);
                      });
                      drawRef.current?.(nodesRef.current);
                    }}
                    className="flex-1 h-1 rounded-full appearance-none bg-brd/40 cursor-pointer accent-brand"
                  />
                  <span className="text-[10px] text-content-muted w-8 text-right tabular-nums">
                    {Math.round((ctxMenuOpacity ?? (nodeOpacityRef.current.get(ctxMenu.hitNode.id) ?? nodeOpacity)) * 100)}%
                  </span>
                </div>

                <div className="h-px bg-brd/40 my-0.5" />
              </>
            )}

            {/* ── Node-specific actions ── */}
            {ctxMenu.hitNode && (
              <>
                <button
                  onClick={() => handleHideNode(ctxMenu.hitNode.id)}
                  className="w-full text-left px-3 py-1.5 text-content hover:bg-surface-inset transition-colors flex items-center gap-2"
                >
                  Hide this node
                </button>
                {ctxMenu.hitNode.type === 'ec' && (
                  <button
                    onClick={() => {
                      const ecLabel = ctxMenu.hitNode.label || ctxMenu.hitNode.id.replace(/^EC_/, '');
                      setProteinDialogEc(ecLabel);
                      setCtxMenu(null);
                    }}
                    className="w-full text-left px-3 py-1.5 text-content hover:bg-surface-inset transition-colors flex items-center gap-2"
                  >
                    Protein Viewer
                  </button>
                )}
                {/reaction-/.test(ctxMenu.hitNode.type) && (
                  <button
                    onClick={() => handleCollapseNode(ctxMenu.hitNode.id)}
                    className="w-full text-left px-3 py-1.5 text-content hover:bg-surface-inset transition-colors flex items-center gap-2"
                  >
                    {collapsedRoots.has(ctxMenu.hitNode.id) ? 'Expand subtree' : 'Collapse subtree'}
                  </button>
                )}
              </>
            )}

            {/* Show all hidden */}
            {(hiddenIds.size > 0 || collapsedRoots.size > 0) && (
              <button
                onClick={handleShowAll}
                className="w-full text-left px-3 py-1.5 text-content hover:bg-surface-inset transition-colors flex items-center gap-2"
              >
                Show all hidden ({hiddenIds.size + collapsedRoots.size})
              </button>
            )}

            {/* ── Alignment tools (multi-select only) ── */}
            {selectedNodes.length >= 2 && (
              <>
                <div className="h-px bg-brd/40 my-0.5" />
                <button
                  onClick={() => setShowAlignMenu(prev => !prev)}
                  className="w-full text-left px-3 py-1.5 text-content hover:bg-surface-inset transition-colors flex items-center gap-2"
                >
                  <span className="text-content-muted">⊞</span>
                  Align / Distribute {showAlignMenu ? '▾' : '▸'}
                </button>
                {showAlignMenu && (
                  <div className="px-1 pb-1">
                    <div className="grid grid-cols-3 gap-0.5">
                      {[
                        { type: 'alignLeft', label: '⫷ Left' },
                        { type: 'centerH', label: '⫿ Center' },
                        { type: 'alignRight', label: '⫸ Right' },
                        { type: 'alignTop', label: '⊤ Top' },
                        { type: 'centerV', label: '⊝ Middle' },
                        { type: 'alignBottom', label: '⊥ Bottom' },
                      ].map(a => (
                        <button
                          key={a.type}
                          onClick={() => applyAlignment(a.type)}
                          className="px-1.5 py-1 text-[10px] text-content hover:bg-surface-inset rounded transition-colors text-center"
                        >
                          {a.label}
                        </button>
                      ))}
                    </div>
                    <div className="grid grid-cols-2 gap-0.5 mt-0.5">
                      <button
                        onClick={() => applyAlignment('distributeH')}
                        className="px-1.5 py-1 text-[10px] text-content hover:bg-surface-inset rounded transition-colors text-center"
                      >
                        Distribute H
                      </button>
                      <button
                        onClick={() => applyAlignment('distributeV')}
                        className="px-1.5 py-1 text-[10px] text-content hover:bg-surface-inset rounded transition-colors text-center"
                      >
                        Distribute V
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}

            {/* ── Group transform actions ── */}
            {selectedNodes.length > 0 && (
              <>
                <div className="h-px bg-brd/40 my-0.5" />
                {GROUP_ACTIONS.map(a => (
                  <button
                    key={a.type}
                    onClick={() => applyGroupTransform(a.type)}
                    className="w-full text-left px-3 py-1.5 text-content hover:bg-surface-inset transition-colors flex items-center gap-2"
                  >
                    <span className="text-base leading-none text-content-muted select-none">{a.icon}</span>
                    {a.label}
                  </button>
                ))}
              </>
            )}
          </div>
        )}

        {/* Protein Domain Viewer Dialog (triggered from EC node context menu) */}
        <ProteinDialog
          isOpen={!!proteinDialogEc}
          onClose={() => setProteinDialogEc(null)}
          ecNumber={proteinDialogEc}
        />
      </div>
    );
  }
);

export default GraphRendererCanvas; 