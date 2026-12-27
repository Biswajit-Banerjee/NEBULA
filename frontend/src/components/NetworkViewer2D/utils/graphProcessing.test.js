import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  processData,
  computeCanonicalBands,
  applyHierarchicalLayout,
  SUB_COL_GAP,
  GEN_GAP,
  ROW_SPACING,
} from './graphProcessing.js';

const BAND_WIDTH = 4 * SUB_COL_GAP + GEN_GAP;

/** Build a synthetic 10-generation (Seed..Gen 9) metabolic network with shared ECs. */
function buildTenGenDataset() {
  const reactions = [];
  for (let g = 0; g < 9; g++) {
    // Two parallel reactions per generation transition g -> g+1
    for (let k = 0; k < 2; k++) {
      const sub = `C${String(g * 10 + k).padStart(5, '0')}`;
      const prod = `C${String((g + 1) * 10 + k).padStart(5, '0')}`;
      const ecList = [`1.${g}.${k}.1`];
      // Shared enzyme across Gen 2 and Gen 8 to test cross-band EC relocation
      if ((g === 1 || g === 7) && k === 0) {
        ecList.push('2.6.1.1');
      }
      reactions.push({
        reaction: `R${g}_${k}`,
        equation: `${sub} => ${prod}`,
        transition: `${g} -> ${g + 1}`,
        ec_list: ecList,
        compound_generation: {
          [sub]: g,
          [prod]: g + 1,
        },
      });
    }
  }
  return reactions;
}

/** Expected canonical X for a node given bandIdx and type. */
function expectedX(bandIdx, type, spacingScale = 1.0) {
  const slot =
    type === 'compound' ? 0
      : type === 'reaction-in' ? 1
      : type === 'ec' ? 2
      : type === 'reaction-out' ? 3
      : 2;
  const gap = SUB_COL_GAP * spacingScale;
  const genGap = GEN_GAP * spacingScale;
  return bandIdx * (4 * gap + genGap) + slot * gap;
}

/** Mirror GraphRendererCanvas layout effect with a persistent positionCache. */
function runLayoutStep(data, minGen, maxGen, positionCache, spacingScale = 1.0, pinned = null) {
  const canonicalBands = computeCanonicalBands(data);
  const { nodes, links } = processData(data, maxGen, minGen);
  const nodesCopy = nodes.map((n) => ({ ...n }));
  const linksCopy = links.map((l) => ({ ...l }));

  const result = applyHierarchicalLayout(
    nodesCopy,
    300,
    positionCache,
    false,
    linksCopy,
    spacingScale,
    pinned,
    canonicalBands,
  );

  nodesCopy.forEach((n) => {
    const prev = positionCache[n.id];
    positionCache[n.id] = {
      x: n.x,
      y: n.y,
      subCol: n._subCol,
      spacingScale,
      manual: Boolean(prev?.manual),
    };
  });

  return result;
}

test('computeCanonicalBands collects all bands from full in-memory data and skips empty gaps', () => {
  assert.deepEqual(computeCanonicalBands([]), []);
  assert.deepEqual(computeCanonicalBands(null), []);

  const dense = buildTenGenDataset();
  assert.deepEqual(computeCanonicalBands(dense), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

  // Sparse dataset jumping 0 -> 3 -> 7
  const sparse = [
    {
      reaction: 'R_a',
      equation: 'C00001 => C00002',
      transition: '0 -> 3',
      ec_list: ['1.1.1.1'],
      compound_generation: { C00001: 0, C00002: 3 },
    },
    {
      reaction: 'R_b',
      equation: 'C00002 => C00003',
      transition: '3 -> 7',
      ec_list: ['1.1.1.2'],
      compound_generation: { C00002: 3, C00003: 7 },
    },
  ];
  assert.deepEqual(computeCanonicalBands(sparse), [0, 2, 3, 6, 7]);
});

test('slider scrub to [8,9], play, and drag left slider back to 0 never collapses generations', () => {
  const data = buildTenGenDataset();
  const cache = {};

  // 1. Initial load at Gen 0
  runLayoutStep(data, 0, 0, cache);
  // 2. Right slider dragged to max (9), left slider dragged just before it (8)
  runLayoutStep(data, 0, 9, cache);
  const window89 = runLayoutStep(data, 8, 9, cache);

  // Even while viewing only [8, 9], bands 7, 8, 9 stay in canonical columns 7, 8, 9
  assert.deepEqual(window89.genMap, [
    { gen: 7, idx: 7 },
    { gen: 8, idx: 8 },
    { gen: 9, idx: 9 },
  ]);
  const gen9CompoundIn89 = window89.nodes.find((n) => n.id === 'C00090');
  assert.equal(gen9CompoundIn89.x, 9 * BAND_WIDTH);

  // Shared EC 2.6.1.1 is temporarily in Band 7 (for 7->8 transition) while viewing [8, 9]
  const sharedEcIn89 = window89.nodes.find((n) => n.id === 'ec_2.6.1.1');
  assert.equal(sharedEcIn89.x, expectedX(7, 'ec'));

  // 3. Play pressed inside [8, 9] -> replays 8, then 9
  runLayoutStep(data, 8, 8, cache);
  runLayoutStep(data, 8, 9, cache);

  // 4. Drag left slider step-by-step from 8 back down to 0
  let finalResult = null;
  for (let lo = 7; lo >= 0; lo--) {
    finalResult = runLayoutStep(data, lo, 9, cache);
  }

  // Every generation 0..9 must have its exact canonical column X and header idx
  assert.deepEqual(
    finalResult.genMap,
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((g) => ({ gen: g, idx: g })),
  );

  for (const node of finalResult.nodes) {
    const expectedBand =
      node.type === 'compound' || node.type === 'reaction-in'
        ? node.generation
        : Math.max(0, node.generation - 1);
    assert.equal(
      node.x,
      expectedX(expectedBand, node.type),
      `Node ${node.id} (${node.type}, gen=${node.generation}) collapsed to x=${node.x}`,
    );
  }

  // Shared EC 2.6.1.1 returned cleanly to Band 1 (earliest active gen = 2)
  const sharedEcFinal = finalResult.nodes.find((n) => n.id === 'ec_2.6.1.1');
  assert.equal(sharedEcFinal.x, expectedX(1, 'ec'));

  // No overlapping nodes within any sub-column
  const bySubCol = new Map();
  for (const n of finalResult.nodes) {
    if (!bySubCol.has(n._subCol)) bySubCol.set(n._subCol, []);
    bySubCol.get(n._subCol).push(n);
  }
  for (const [sc, col] of bySubCol) {
    col.sort((a, b) => a.y - b.y);
    for (let i = 1; i < col.length; i++) {
      assert.ok(
        col[i].y - col[i - 1].y >= ROW_SPACING - 0.5,
        `Overlap in subCol ${sc}: ${col[i - 1].id} (${col[i - 1].y}) and ${col[i].id} (${col[i].y})`,
      );
    }
  }
});

test('reset layout while filtered to [8,9] still anchors nodes to canonical columns from full data', () => {
  const data = buildTenGenDataset();
  const freshCache = {};
  const result = runLayoutStep(data, 8, 9, freshCache);

  const gen8Comp = result.nodes.find((n) => n.id === 'C00080');
  const gen9Comp = result.nodes.find((n) => n.id === 'C00090');
  assert.equal(gen8Comp.x, 8 * BAND_WIDTH);
  assert.equal(gen9Comp.x, 9 * BAND_WIDTH);
});

test('cofactor re-filter keeps existing auto-placed nodes stationary and avoids overlap with new nodes', () => {
  const baseData = buildTenGenDataset();
  const cache = {};
  const before = runLayoutStep(baseData, 0, 9, cache);
  const beforePos = new Map(before.nodes.map((n) => [n.id, { x: n.x, y: n.y }]));

  // Add a cofactor-like extra reaction in Gen 0 -> 1
  const withExtra = [
    ...baseData,
    {
      reaction: 'R0_cof',
      equation: 'Z00001 + C00000 => C00010 + Z00002',
      transition: '0 -> 1',
      ec_list: ['9.9.9.9'],
      compound_generation: { Z00001: 0, C00000: 0, C00010: 1, Z00002: 1 },
    },
  ];
  const after = runLayoutStep(withExtra, 0, 9, cache);

  // All previously visible nodes stay at their exact positions
  for (const n of after.nodes) {
    const prev = beforePos.get(n.id);
    if (prev) {
      assert.equal(n.x, prev.x, `Existing node ${n.id} shifted X`);
      assert.equal(n.y, prev.y, `Existing node ${n.id} shifted Y`);
    }
  }

  // Newly added nodes do not collide with any node in their sub-column
  const bySubCol = new Map();
  for (const n of after.nodes) {
    if (!bySubCol.has(n._subCol)) bySubCol.set(n._subCol, []);
    bySubCol.get(n._subCol).push(n);
  }
  for (const col of bySubCol.values()) {
    col.sort((a, b) => a.y - b.y);
    for (let i = 1; i < col.length; i++) {
      assert.ok(col[i].y - col[i - 1].y >= ROW_SPACING - 0.5);
    }
  }
});

test('manually dragged nodes stay sticky across slider scrubs while other nodes keep canonical columns', () => {
  const data = buildTenGenDataset();
  const cache = {};
  const initial = runLayoutStep(data, 0, 9, cache);
  const dragged = initial.nodes.find((n) => n.id === 'C00080');

  // Simulate user dragging C00080 to a custom position
  cache[dragged.id] = {
    x: 1234,
    y: -567,
    subCol: dragged._subCol,
    spacingScale: 1.0,
    manual: true,
  };

  runLayoutStep(data, 8, 9, cache);
  const afterReturn = runLayoutStep(data, 0, 9, cache);
  const moved = afterReturn.nodes.find((n) => n.id === 'C00080');
  assert.equal(moved.x, 1234);
  assert.equal(moved.y, -567);

  // Other Gen 8 nodes stay at canonical column 8
  const sibling = afterReturn.nodes.find((n) => n.id === 'C00081');
  assert.equal(sibling.x, 8 * BAND_WIDTH);
});

test('tall columns (36 nodes) and spacingScale changes resolve without residual overlap', () => {
  const nodes = Array.from({ length: 36 }, (_, i) => ({
    id: `C${String(i).padStart(5, '0')}`,
    type: 'compound',
    generation: 7,
  }));
  const cache = {};
  const canonicalBands = [0, 1, 2, 3, 4, 5, 6, 7];

  const first = applyHierarchicalLayout(nodes.map((n) => ({ ...n })), 300, cache, false, [], 1.0, null, canonicalBands);
  first.nodes.forEach((n) => {
    cache[n.id] = { x: n.x, y: n.y, subCol: n._subCol, spacingScale: 1.0, manual: false };
  });

  // Increase spacingScale to 1.5 and verify column X and Y gaps scale cleanly
  const scaled = applyHierarchicalLayout(nodes.map((n) => ({ ...n })), 300, cache, false, [], 1.5, null, canonicalBands);
  scaled.nodes.sort((a, b) => a.y - b.y);
  for (let i = 0; i < scaled.nodes.length; i++) {
    assert.equal(scaled.nodes[i].x, expectedX(7, 'compound', 1.5));
    if (i > 0) {
      assert.ok(scaled.nodes[i].y - scaled.nodes[i - 1].y >= ROW_SPACING * 1.5 - 0.5);
    }
  }
});
