// utils/graphProcessing.js

/**
 * Process data for visualization based on current generation
 * @param {Array} data - Raw results data
 * @param {number} currentGen - Current generation to display (upper bound)
 * @param {number} minVisibleGen - Minimum visible generation (lower bound, default 0)
 * @returns {Object} Object with nodes and links arrays
 */
export const processData = (data, currentGen, minVisibleGen = 0) => {
    // Check if data is valid and iterable
    if (!data || !Array.isArray(data) || data.length === 0)
      return { nodes: [], links: [] };
  
    const nodes = [];
    const links = [];
    const uniqueNodes = new Map();
    // Track already-added edges to prevent duplicates when the same reaction
    // appears in `data` more than once (different pairIndex / generation)
    const linkSet = new Set();
    const addLink = (link) => {
      const src = link.source?.id ?? link.source;
      const tgt = link.target?.id ?? link.target;
      const key = `${src}|${tgt}|${link.type}`;
      if (linkSet.has(key)) return;
      linkSet.add(key);
      links.push(link);
    };
  
    // Helper function to add node if it doesn't exist yet
    const addUniqueNode = (id, type, generation, props = {}, pairIndex = null) => {
      if (!uniqueNodes.has(id)) {
        const node = {
          id,
          type,
          generation,
          pairIndices: pairIndex !== null ? [pairIndex] : [],
          ...props,
        };
        nodes.push(node);
        uniqueNodes.set(id, node);
        return node;
      }
  
      // If node already exists, merge the pair metadata
      const existing = uniqueNodes.get(id);
      if (pairIndex !== null && !existing.pairIndices.includes(pairIndex)) {
        existing.pairIndices.push(pairIndex);
      }
      return existing;
    };
  
    // First pass: Add all compounds for the current generation
    data.forEach((reaction) => {
      if (reaction.compound_generation) {
        Object.entries(reaction.compound_generation).forEach(
          ([compound, gen]) => {
            // Only add if the generation is within visible range
            if (parseInt(gen) <= currentGen && parseInt(gen) >= minVisibleGen) {
              addUniqueNode(compound, "compound", parseInt(gen), {
                label: compound,
                isVisible: true,
              }, reaction.pairIndex ?? null);
            }
          }
        );
      }
    });
  
    // Second pass: Process reactions and their connections
    data.forEach((reaction) => {
      try {
        // Parse the transition to get source and target generations
        const transition = reaction.transition;
        let sourceGen = 0;
        let targetGen = 0;
  
        if (transition) {
          const match = transition.match(/(\d+)\s*->\s*(\d+)/);
          if (match) {
            sourceGen = parseInt(match[1]);
            targetGen = parseInt(match[2]);
          }
        }
  
        // Skip reactions outside the visible generation range
        if (targetGen > currentGen || targetGen < minVisibleGen) return;
  
        // Parse equation to get reactants and products
        const parts = reaction.equation.split("=>").map((s) => s.trim());
        if (parts.length !== 2) return;
  
        const [reactantsStr, productsStr] = parts;
  
        const reactants = reactantsStr.split("+").map((s) => {
          const parts = s.trim().match(/^(\d*\.?\d*)\s*(.+)$/);
          return {
            id: parts ? parts[2].trim() : s.trim(),
            stoichiometry: parts && parts[1] ? parseFloat(parts[1]) : 1,
          };
        });
  
        const products = productsStr.split("+").map((s) => {
          const parts = s.trim().match(/^(\d*\.?\d*)\s*(.+)$/);
          return {
            id: parts ? parts[2].trim() : s.trim(),
            stoichiometry: parts && parts[1] ? parseFloat(parts[1]) : 1,
          };
        });
  
        // Create reaction nodes - reactant node
        const reactantNodeId = `${reaction.reaction}_r`;
        const reactantNode = addUniqueNode(
          reactantNodeId,
          "reaction-in",
          sourceGen,
          {
            label: reaction.reaction,
            reaction: reaction,
          },
          reaction.pairIndex ?? null
        );
  
        // Only add product nodes if we're at the target generation or higher
        if (currentGen >= targetGen) {
          // Create product node
          const productNodeId = `${reaction.reaction}_p`;
          const productNode = addUniqueNode(
            productNodeId,
            "reaction-out",
            targetGen,
            {
              label: reaction.reaction,
              reaction: reaction,
            },
            reaction.pairIndex ?? null
          );
  
          // Add link between reaction nodes
          addLink({
            source: reactantNodeId,
            target: productNodeId,
            type: "reaction",
            generation: targetGen,
            pairIndices: reaction.pairIndex !== undefined ? [reaction.pairIndex] : [],
          });
  
          // Add EC nodes if present and we're at target generation
          if (
            reaction.ec_list &&
            reaction.ec_list.length > 0 &&
            currentGen >= targetGen
          ) {
            reaction.ec_list.forEach((ec) => {
              if (ec && ec !== "N/A") {
                // EC nodes are unique by enzyme number only — one node per enzyme
                // regardless of which generation or reaction uses it.
                const ecNodeId = `ec_${ec}`;

                addUniqueNode(ecNodeId, "ec", targetGen, {
                  label: ec,
                  ec: ec,
                  generation: targetGen,
                }, reaction.pairIndex ?? null);

                // addLink deduplicates by (source, target, type) — safe to call repeatedly
                addLink({
                  source: reactantNodeId,
                  target: ecNodeId,
                  type: "ec-in",
                  generation: targetGen,
                  pairIndices: reaction.pairIndex !== undefined ? [reaction.pairIndex] : [],
                });

                addLink({
                  source: ecNodeId,
                  target: productNodeId,
                  type: "ec-out",
                  generation: targetGen,
                  pairIndices: reaction.pairIndex !== undefined ? [reaction.pairIndex] : [],
                });
              }
            });
          }
  
          // Connect products to reaction product node
          products.forEach((product) => {
            if (uniqueNodes.get(product.id)) {
              addLink({
                source: productNodeId,
                target: product.id,
                type: "product",
                stoichiometry: product.stoichiometry,
                generation: targetGen,
                pairIndices: reaction.pairIndex !== undefined ? [reaction.pairIndex] : [],
              });
            }
          });
        }

        // Always connect reactants to reaction reactant node if the compound is visible
        reactants.forEach((reactant) => {
          if (uniqueNodes.get(reactant.id)) {
            addLink({
              source: reactant.id,
              target: reactantNodeId,
              type: "substrate",
              stoichiometry: reactant.stoichiometry,
              generation: sourceGen,
              pairIndices: reaction.pairIndex !== undefined ? [reaction.pairIndex] : [],
            });
          }
        });
      } catch (err) {
        console.error("Error processing reaction:", err);
      }
    });
  
    return { nodes, links };
  };
  
  // ── Layout constants ──
  // Gap between sub-columns within a generation band
  export const SUB_COL_GAP = 180;
  // Gap between generation bands
  export const GEN_GAP = 200;
  // Vertical spacing between nodes within a sub-column (must be > 2 × collision radius)
  export const ROW_SPACING = 90;

  // Sub-column order per transition band N→N+1:
  //   compound(gen=N) → reaction-in(gen=N) → ec(gen=N+1) → reaction-out(gen=N+1) → compound(gen=N+1)
  //   circle           rectangle             oval           rectangle               circle
  //
  // Band index = N.  Each band has 4 slots (0–3).
  // compound & reaction-in use their own gen as the band.
  // ec & reaction-out have generation = targetGen, so their band = gen - 1.
  const computeSubColumn = (node) => {
    const gen = node.generation || 0;
    switch (node.type) {
      case "compound":
        // Band = gen, slot 0
        return gen * 4;
      case "reaction-in":
        // Band = gen (source side), slot 1
        return gen * 4 + 1;
      case "ec":
        // Band = gen-1 (ec has gen=targetGen, belongs to previous transition), slot 2
        return Math.max(0, gen - 1) * 4 + 2;
      case "reaction-out":
        // Band = gen-1 (reaction-out has gen=targetGen), slot 3
        return Math.max(0, gen - 1) * 4 + 3;
      default:
        return gen * 4 + 2;
    }
  };

  /**
   * Compute the X position for a sub-column index.
   * Sub-columns within a gen band are tightly spaced (SUB_COL_GAP),
   * with a larger GEN_GAP between bands.
   */
  const subColToX = (subCol) => {
    const genBand = Math.floor(subCol / 4);
    const slot = subCol % 4;
    return genBand * (4 * SUB_COL_GAP + GEN_GAP) + slot * SUB_COL_GAP;
  };

  /**
   * Find the longest directed path through the graph (the "backbone").
   * Uses a greedy forward walk: at each step pick the neighbor with the
   * highest generation (prefers compounds over reaction nodes for ties).
   * O(n + m) — safe for 10K+ nodes.
   */
  const findBackbone = (nodes, links) => {
    // Build directed adjacency: source → [targets]
    const adj = {};
    links.forEach((l) => {
      const s = l.source?.id || l.source;
      const t = l.target?.id || l.target;
      if (!adj[s]) adj[s] = [];
      adj[s].push(t);
    });

    const nodeMap = new Map(nodes.map((n) => [n.id, n]));

    // Find max generation
    let maxGen = 0;
    nodes.forEach((n) => { if ((n.generation || 0) > maxGen) maxGen = n.generation; });

    // Find all gen-0 compounds as starting points
    const starts = nodes.filter((n) => n.type === "compound" && (n.generation || 0) === 0);
    if (starts.length === 0 && nodes.length > 0) {
      // Fallback: node with lowest generation
      const sorted = [...nodes].sort((a, b) => (a.generation || 0) - (b.generation || 0));
      starts.push(sorted[0]);
    }

    let bestPath = [];

    // Greedy forward walk from each start — pick neighbor with highest gen
    const tryStarts = Math.min(starts.length, 20);
    for (let si = 0; si < tryStarts; si++) {
      const path = [starts[si].id];
      const visited = new Set(path);
      let cur = starts[si].id;

      while (true) {
        const neighbors = (adj[cur] || []).filter((id) => !visited.has(id));
        if (neighbors.length === 0) break;

        // Sort: prefer higher generation, then compounds over others
        neighbors.sort((a, b) => {
          const na = nodeMap.get(a);
          const nb = nodeMap.get(b);
          const ga = na ? na.generation || 0 : 0;
          const gb = nb ? nb.generation || 0 : 0;
          if (gb !== ga) return gb - ga;
          // Prefer compounds (they continue the chain)
          const ta = na && na.type === "compound" ? 0 : 1;
          const tb = nb && nb.type === "compound" ? 0 : 1;
          return ta - tb;
        });

        const next = neighbors[0];
        path.push(next);
        visited.add(next);
        cur = next;
      }

      if (path.length > bestPath.length) {
        bestPath = path;
      }
    }

    return bestPath;
  };

  /**
   * Compute the canonical sorted list of populated generation bands from the
   * full in-memory dataset `data` (ignoring timeline slider bounds).
   * Every generation band present in `data` receives a fixed column index so
   * scrubbing the min/max generation sliders, playing, or refreshing the layout
   * never collapses generations into another generation's column space.
   */
  export const computeCanonicalBands = (data) => {
    if (!Array.isArray(data) || data.length === 0) return [];
    const bands = new Set();
    data.forEach((reaction) => {
      if (reaction.compound_generation) {
        Object.values(reaction.compound_generation).forEach((gen) => {
          const g = parseInt(gen, 10);
          if (!Number.isNaN(g)) bands.add(Math.max(0, g));
        });
      }
      if (reaction.equation && reaction.equation.includes("=>")) {
        let sourceGen = 0;
        let targetGen = 0;
        if (reaction.transition) {
          const match = reaction.transition.match(/(\d+)\s*->\s*(\d+)/);
          if (match) {
            sourceGen = parseInt(match[1], 10);
            targetGen = parseInt(match[2], 10);
          }
        }
        if (!Number.isNaN(sourceGen)) bands.add(Math.max(0, sourceGen));
        if (!Number.isNaN(targetGen)) bands.add(Math.max(0, targetGen - 1));
      }
    });
    return [...bands].sort((a, b) => a - b);
  };

  /**
   * Apply hierarchical backbone-first layout.
   *
   * 1. Each node gets a sub-column X based on (generation, type) mapped through
   *    the canonical generation bands of the full in-memory dataset:
   *    compound(g) → reaction-in(g) → ec(g) → reaction-out(g) → compound(g+1) → ...
   * 2. The longest path (backbone) is laid out along y = centerY.
   * 3. Non-backbone nodes are placed above/below the backbone,
   *    ordered to minimize edge crossings.
   */
  export const applyHierarchicalLayout = (
    nodes,
    centerY,
    positionCache = {},
    nodesLocked = false,
    links = [],
    spacingScale = 1.0,
    pinnedPositions = null,  // Map<safeId, {x,y}> — from SVG import, takes absolute precedence
    canonicalBands = null    // Sorted array of populated bands from full in-memory dataset
  ) => {
    if (!nodes.length) return { nodes, genMap: [] };

    // ── Canonical generation band mapping ──
    // Collect bands present in the currently visible nodes
    const visibleBandSet = new Set();
    nodes.forEach((n) => {
      const sc = computeSubColumn(n);
      visibleBandSet.add(Math.floor(sc / 4));
    });
    const sortedVisibleBands = [...visibleBandSet].sort((a, b) => a - b);

    // Build canonical band universe from full in-memory data (plus any visible bands as safety net)
    const allBandSet = new Set(Array.isArray(canonicalBands) ? canonicalBands : []);
    sortedVisibleBands.forEach((band) => allBandSet.add(band));
    const sortedAllBands = [...allBandSet].sort((a, b) => a - b);

    // Map original band → canonical compact column index
    const bandToCompact = new Map();
    sortedAllBands.forEach((band, idx) => { bandToCompact.set(band, idx); });

    // genMap: array of { gen: originalGen, idx: canonicalIdx } for visible column headers
    const genMap = sortedVisibleBands.map((band) => ({
      gen: band,
      idx: bandToCompact.get(band),
    }));

    // Scale sub-column X positions by spacingScale, using canonical band index
    const scaledSubColToX = (subCol, compactBand) => {
      const slot = subCol % 4;
      const gap = SUB_COL_GAP * spacingScale;
      const genGap = GEN_GAP * spacingScale;
      return compactBand * (4 * gap + genGap) + slot * gap;
    };

    // Assign targetX based on sub-column with canonical band mapping
    nodes.forEach((n) => {
      const sc = computeSubColumn(n);
      const origBand = Math.floor(sc / 4);
      const compactBand = bandToCompact.get(origBand) ?? origBand;
      n._subCol = compactBand * 4 + (sc % 4);
      n.targetX = scaledSubColToX(sc, compactBand);
    });

    // ── Backbone detection ──
    const backbone = findBackbone(nodes, links);
    const backboneSet = new Set(backbone);

    // ── Group non-backbone nodes by sub-column ──
    const nonBackboneBySubCol = {};
    nodes.forEach((n) => {
      if (backboneSet.has(n.id)) return;
      const sc = n._subCol;
      if (!nonBackboneBySubCol[sc]) nonBackboneBySubCol[sc] = [];
      nonBackboneBySubCol[sc].push(n);
    });

    // Sort within each sub-column by id for determinism
    Object.values(nonBackboneBySubCol).forEach((arr) => {
      arr.sort((a, b) => (a.id || "").localeCompare(b.id || ""));
    });

    // Helper: sanitize id for pinned position lookup (mirrors svgLayout.safeId)
    const _safeId = (s) => String(s).replace(/[^a-zA-Z0-9_-]/g, '_');

    const MIN_DIST = ROW_SPACING * spacingScale;
    const _manualOrPinnedIds = new Set(); // SVG-imported or explicitly user-moved nodes
    const _existingAutoIds = new Set();   // Auto-placed nodes keeping their current column & spacing
    const occupiedYBySubCol = new Map();  // subCol -> array of occupied Y values from kept/pinned nodes

    const recordOccupiedY = (subCol, y) => {
      if (!occupiedYBySubCol.has(subCol)) occupiedYBySubCol.set(subCol, []);
      occupiedYBySubCol.get(subCol).push(y);
    };

    const findFreeYInSubCol = (subCol, preferredY) => {
      const occupied = occupiedYBySubCol.get(subCol);
      const isFree = (y) => !occupied || occupied.every((oy) => Math.abs(y - oy) >= MIN_DIST - 0.5);
      if (isFree(preferredY)) return preferredY;
      for (let step = 1; step <= 500; step++) {
        const up = centerY - step * MIN_DIST;
        if (isFree(up)) return up;
        const down = centerY + step * MIN_DIST;
        if (isFree(down)) return down;
      }
      return preferredY;
    };

    // Pass 1: Place pinned, manually moved, and unchanged cached nodes first so
    // newly appearing nodes can claim free Y slots around them without causing jitter.
    const deferredPlacement = [];
    const classifyAndPlace = (node, defaultY) => {
      const pinned = pinnedPositions?.get?.(_safeId(node.id));
      const cached = positionCache[node.id];
      if (pinned) {
        node.x = pinned.x;
        node.y = pinned.y;
        _manualOrPinnedIds.add(node.id);
        if (Math.abs(node.x - node.targetX) < MIN_DIST) recordOccupiedY(node._subCol, node.y);
      } else if (
        cached &&
        cached.manual &&
        cached.x !== undefined && !isNaN(cached.x) &&
        cached.y !== undefined && !isNaN(cached.y)
      ) {
        node.x = cached.x;
        node.y = cached.y;
        _manualOrPinnedIds.add(node.id);
        if (Math.abs(node.x - node.targetX) < MIN_DIST) recordOccupiedY(node._subCol, node.y);
      } else if (
        cached &&
        cached.x !== undefined && !isNaN(cached.x) &&
        (cached.subCol === undefined || cached.subCol === node._subCol) &&
        (cached.spacingScale === undefined || cached.spacingScale === spacingScale)
      ) {
        // Same canonical sub-column and spacing — keep sticky position
        node.x = cached.subCol === node._subCol ? node.targetX : cached.x;
        node.y = (cached.y !== undefined && !isNaN(cached.y)) ? cached.y : defaultY;
        _existingAutoIds.add(node.id);
        recordOccupiedY(node._subCol, node.y);
      } else {
        deferredPlacement.push({ node, defaultY, cached });
      }
      if (nodesLocked && node.x !== undefined && node.y !== undefined) {
        node.fx = node.x;
        node.fy = node.y;
      }
    };

    // ── Classify backbone nodes at y = centerY ──
    backbone.forEach((id) => {
      const node = nodes.find((n) => n.id === id);
      if (!node) return;
      classifyAndPlace(node, centerY);
      node._isBackbone = true;
    });

    // ── Classify non-backbone nodes above/below the backbone ──
    Object.entries(nonBackboneBySubCol).forEach(([sc, arr]) => {
      const half = Math.ceil(arr.length / 2);
      arr.forEach((node, i) => {
        const defaultY = i < half
          ? centerY - (i + 1) * MIN_DIST
          : centerY + (i - half + 1) * MIN_DIST;
        classifyAndPlace(node, defaultY);
        node._isBackbone = false;
      });
    });

    // Pass 2: Place fresh nodes and nodes whose canonical column or spacing changed
    deferredPlacement.forEach(({ node, defaultY, cached }) => {
      node.x = node.targetX;
      if (cached && cached.y !== undefined && !isNaN(cached.y) && (cached.subCol === undefined || cached.subCol === node._subCol)) {
        // Same sub-column, spacingScale changed — scale Y smoothly around centerY
        const prevScale = (cached.spacingScale && cached.spacingScale > 0) ? cached.spacingScale : 1.0;
        node.y = centerY + (cached.y - centerY) * (spacingScale / prevScale);
      } else {
        node.y = findFreeYInSubCol(node._subCol, defaultY);
      }
      recordOccupiedY(node._subCol, node.y);
      if (nodesLocked) { node.fx = node.x; node.fy = node.y; }
    });

    // ── Static collision resolution (replaces physics) ──
    // Group non-manual/non-pinned nodes by sub-column, sort by y, and separate any too close.
    const byCol = {};
    nodes.forEach((n) => {
      if (_manualOrPinnedIds.has(n.id)) return;
      const col = n._subCol;
      if (!byCol[col]) byCol[col] = [];
      byCol[col].push(n);
    });
    // Convergent passes so tall columns (30+ nodes) never retain residual overlap
    Object.values(byCol).forEach((col) => {
      const maxPasses = Math.min(Math.max(col.length, 8), 32);
      for (let pass = 0; pass < maxPasses; pass++) {
        col.sort((a, b) => a.y - b.y);
        let moved = false;
        for (let i = 1; i < col.length; i++) {
          const gap = col[i].y - col[i - 1].y;
          if (gap < MIN_DIST) {
            const push = (MIN_DIST - gap) / 2;
            const iAnchored = _existingAutoIds.has(col[i - 1].id);
            const jAnchored = _existingAutoIds.has(col[i].id);
            if (iAnchored && !jAnchored) {
              col[i].y += push * 2;
            } else if (jAnchored && !iAnchored) {
              col[i - 1].y -= push * 2;
            } else {
              col[i - 1].y -= push;
              col[i].y += push;
            }
            moved = true;
          }
        }
        if (!moved) break;
      }
    });

    // Global pass for any nodes across columns (or near manual/pinned nodes) that are too close
    const GLOBAL_MIN = Math.min(40, SUB_COL_GAP * spacingScale * 0.8);
    for (let pass = 0; pass < 4; pass++) {
      let moved = false;
      for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j < nodes.length; j++) {
          const dx = nodes[j].x - nodes[i].x;
          const dy = nodes[j].y - nodes[i].y;
          const dist = Math.sqrt(dx * dx + dy * dy);
          if (dist < GLOBAL_MIN) {
            const iPinned = _manualOrPinnedIds.has(nodes[i].id);
            const jPinned = _manualOrPinnedIds.has(nodes[j].id);
            if (iPinned && jPinned) continue;
            const push = (GLOBAL_MIN - dist) / 2 + 0.5;
            const nx = dist > 1e-6 ? dx / dist : 0;
            const ny = dist > 1e-6 ? dy / dist : 1;
            const iAnchored = _existingAutoIds.has(nodes[i].id);
            const jAnchored = _existingAutoIds.has(nodes[j].id);
            if (iPinned || (iAnchored && !jPinned && !jAnchored)) {
              nodes[j].x += nx * push * 2;
              nodes[j].y += ny * push * 2;
            } else if (jPinned || (jAnchored && !iPinned && !iAnchored)) {
              nodes[i].x -= nx * push * 2;
              nodes[i].y -= ny * push * 2;
            } else {
              nodes[i].x -= nx * push;
              nodes[i].y -= ny * push;
              nodes[j].x += nx * push;
              nodes[j].y += ny * push;
            }
            moved = true;
          }
        }
      }
      if (!moved) break;
    }

    // Update position cache after collision resolution
    nodes.forEach((n) => {
      if (positionCache[n.id]) {
        positionCache[n.id] = {
          x: n.x,
          y: n.y,
          subCol: n._subCol,
          spacingScale,
          manual: Boolean(positionCache[n.id].manual),
        };
      }
    });

    return { nodes, genMap };
  };