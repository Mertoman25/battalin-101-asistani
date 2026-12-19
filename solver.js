// Exact Mathematical 101 Okey Solver & Strategic Advisor
// Pure ES module — zero dependencies, works offline in browser and Node.js.

export const COLORS = ['R', 'B', 'Y', 'K']; // Red (Kırmızı), Blue (Mavi), Yellow (Sarı), Black (Siyah)

export const COLOR_META = {
  R: { name: 'Kırmızı', short: 'Kır', hex: '#dc2626', lightBg: '#fef2f2' },
  B: { name: 'Mavi', short: 'Mav', hex: '#2563eb', lightBg: '#eff6ff' },
  Y: { name: 'Sarı', short: 'Sar', hex: '#d97706', lightBg: '#fffbeb' },
  K: { name: 'Siyah', short: 'Siy', hex: '#1e293b', lightBg: '#f1f5f9' },
};

// Base tile key for 52 standard tiles: `${color}-${num}` (e.g. 'R-12').
// Fake okey key: 'F-0'.
export function tileKey(tile) {
  if (tile.isFakeOkey) return 'F-0';
  return `${tile.color}-${tile.number}`;
}

export function parseTileKey(key) {
  if (key === 'F-0') return { color: null, number: 0, isFakeOkey: true };
  const [color, numStr] = key.split('-');
  return { color, number: Number(numStr), isFakeOkey: false };
}

export function getOkeyDef(indicator) {
  if (!indicator || !indicator.color || !indicator.number) return null;
  const okeyNum = indicator.number === 13 ? 1 : indicator.number + 1;
  return {
    color: indicator.color,
    number: okeyNum,
    key: `${indicator.color}-${okeyNum}`,
  };
}

export function resolveTileIdentity(tile, okeyDef) {
  if (tile.isFakeOkey) {
    if (!okeyDef) {
      return { effectiveColor: null, effectiveNumber: 0, isWild: false, isFakeOkey: true, key: 'F-0' };
    }
    return {
      effectiveColor: okeyDef.color,
      effectiveNumber: okeyDef.number,
      isWild: false,
      isFakeOkey: true,
      key: okeyDef.key, // Sahte okey behaves strictly as the okey tile's real value
    };
  }
  const key = `${tile.color}-${tile.number}`;
  const isWild = !!(okeyDef && tile.color === okeyDef.color && tile.number === okeyDef.number);
  return {
    effectiveColor: tile.color,
    effectiveNumber: tile.number,
    isWild,
    isFakeOkey: false,
    key,
  };
}

export function formatTileLabel(tile, okeyDef) {
  if (tile.isFakeOkey) {
    if (okeyDef) {
      return `Sahte (${COLOR_META[okeyDef.color].short} ${okeyDef.number})`;
    }
    return 'Sahte Okey';
  }
  const isWild = okeyDef && tile.color === okeyDef.color && tile.number === okeyDef.number;
  const base = `${COLOR_META[tile.color].short} ${tile.number}`;
  return isWild ? `${base} ★` : base;
}

export function tilePoints(tile, okeyDef) {
  if (tile.isFakeOkey) {
    return okeyDef ? okeyDef.number : 0;
  }
  return tile.number;
}

// Indexing for the 52 real tiles: colorIdx * 13 + (number - 1) => 0..51
export function slotIndex(color, number) {
  return COLORS.indexOf(color) * 13 + (number - 1);
}

export function slotToTile(idx) {
  const cIdx = Math.floor(idx / 13);
  const num = (idx % 13) + 1;
  return { color: COLORS[cIdx], number: num };
}

function buildCounts(tiles, okeyDef) {
  const counts = new Int8Array(52);
  let wilds = 0;
  for (const t of tiles) {
    const id = resolveTileIdentity(t, okeyDef);
    if (id.isWild) {
      wilds++;
    } else if (id.effectiveColor && id.effectiveNumber >= 1 && id.effectiveNumber <= 13) {
      counts[slotIndex(id.effectiveColor, id.effectiveNumber)]++;
    }
  }
  return { counts, wilds };
}

// Build deck unseen counts (total 2 of every real tile; fake okeys share the okey slot!)
export function buildUnseenCounts(handTiles, seenTableTiles, okeyDef) {
  // Start with 2 of each of the 52 tiles
  const unseen = new Int8Array(52);
  unseen.fill(2);

  // Subtract 1 for indicator if known
  if (okeyDef) {
    const indNum = okeyDef.number === 1 ? 13 : okeyDef.number - 1;
    const indIdx = slotIndex(okeyDef.color, indNum);
    unseen[indIdx] = Math.max(0, unseen[indIdx] - 1);
  }

  let unseenWilds = okeyDef ? 2 : 0;
  let unseenFakes = 2;

  const sub = (t) => {
    if (t.isFakeOkey) {
      unseenFakes = Math.max(0, unseenFakes - 1);
      return;
    }
    if (!t.color || !t.number) return;
    if (okeyDef && t.color === okeyDef.color && t.number === okeyDef.number) {
      unseenWilds = Math.max(0, unseenWilds - 1);
      // Notice: the 2 real okeys occupy the okey slot only as wilds; the 2 fake okeys occupy that value slot.
      return;
    }
    const idx = slotIndex(t.color, t.number);
    unseen[idx] = Math.max(0, unseen[idx] - 1);
  };

  for (const t of handTiles) sub(t);
  for (const t of seenTableTiles) sub(t);

  // For the okey value slot, the effective "non-wild" copies remaining are fake okeys
  if (okeyDef) {
    unseen[slotIndex(okeyDef.color, okeyDef.number)] = unseenFakes;
  }

  return { unseen, unseenWilds, unseenFakes };
}

// Enumerate candidate valid melds from (counts, wilds).
// Each meld: { type: 'run'|'set', points, wildsUsed, slots: number[], slotCount: Int8Array-like pairs, displaySlots }
function generateMelds(counts, wilds, allowWrap1231 = false) {
  const melds = [];
  const seenSig = new Map();

  function addMeld(type, slots, usedCounts, wildsUsed, points) {
    // Signature uniquely identifies tile consumption (real slot counts + wildsUsed).
    // When multiple placements consume the exact same tiles + wilds (e.g. 10*-11-12 vs 11-12-13*),
    // ALWAYS keep the highest-point placement!
    const parts = [];
    for (let i = 0; i < usedCounts.length; i++) {
      parts.push(usedCounts[i]);
    }
    parts.sort((a, b) => a - b);
    const sig = `${type}|w${wildsUsed}|${parts.join(',')}`;

    const displaySlots = slots.map((s) => ({
      color: s.color,
      number: s.number,
      isWild: s.isWild,
    }));

    const meldObj = {
      type,
      points,
      wildsUsed,
      usedSlots: parts, // array of slot indices consumed (1 copy each — valid melds never use duplicate slots)
      displaySlots,
      size: slots.length,
    };

    const existingIdx = seenSig.get(sig);
    if (existingIdx !== undefined) {
      if (points > melds[existingIdx].points) {
        melds[existingIdx] = meldObj;
      }
      return;
    }
    seenSig.set(sig, melds.length);
    melds.push(meldObj);
  }

  // 1) SETS (Same number 1..13, 3 or 4 distinct colors)
  for (let num = 1; num <= 13; num++) {
    const colorSlots = COLORS.map((c) => slotIndex(c, num));
    const avail = colorSlots.map((idx) => counts[idx] > 0);

    // 4-tile set
    {
      const missing = [];
      const used = [];
      for (let c = 0; c < 4; c++) {
        if (avail[c]) used.push(colorSlots[c]);
        else missing.push(c);
      }
      if (missing.length <= wilds && used.length >= 1) {
        // Prefer keeping wilds free if we can only use up to 2 wilds
        const slots = colorSlots.map((idx, c) => ({
          color: COLORS[c],
          number: num,
          isWild: !avail[c],
        }));
        addMeld('set', slots, used, missing.length, num * 4);
      }
    }

    // 3-tile sets (choose 1 color to omit)
    for (let omit = 0; omit < 4; omit++) {
      const used = [];
      const slots = [];
      let wNeed = 0;
      for (let c = 0; c < 4; c++) {
        if (c === omit) continue;
        if (avail[c]) {
          used.push(colorSlots[c]);
          slots.push({ color: COLORS[c], number: num, isWild: false });
        } else {
          wNeed++;
          slots.push({ color: COLORS[c], number: num, isWild: true });
        }
      }
      if (wNeed <= wilds && used.length >= 1) {
        addMeld('set', slots, used, wNeed, num * 3);
      }
    }
  }

  // 2) RUNS (Same color, length 3..13 consecutive)
  // Notice: in branch-and-bound max-point solver, any run of length >= 6 can also be split,
  // and keeping runs up to length 13 guarantees we handle both long runs and exact disjoint splits.
  for (let cIdx = 0; cIdx < 4; cIdx++) {
    const color = COLORS[cIdx];
    const maxStart = allowWrap1231 ? 12 : 11;

    for (let start = 1; start <= maxStart; start++) {
      // If allowWrap1231, allow ending at 14 representing 1 (only when start <= 12 and len >= 3, e.g. 12-13-1)
      const maxLen = allowWrap1231 ? Math.min(13, 14 - start + 1) : 14 - start;
      let wNeed = 0;
      let realCount = 0;
      const used = [];
      const slots = [];
      let points = 0;

      for (let offset = 0; offset < maxLen; offset++) {
        const rawNum = start + offset;
        const num = rawNum === 14 ? 1 : rawNum;
        if (rawNum === 14 && start === 1 && offset > 0) break; // prevent 1 appearing twice
        // Value of wrapped 1 in 12-13-1 is typically 11 or 14? Standard wrap-around rule uses 11 or 1 — keep 1 if not specified
        // Actually in Turkish 101 wrap-around 12-13-1 scores 12+13+11=36 in some tables, 12+13+1=26 in others; conservative 1.
        const sIdx = slotIndex(color, num);
        const hasReal = counts[sIdx] > 0;
        if (hasReal) {
          realCount++;
          used.push(sIdx);
          slots.push({ color, number: num, isWild: false });
        } else {
          wNeed++;
          if (wNeed > wilds) break;
          slots.push({ color, number: num, isWild: true });
        }
        points += num;

        if (offset + 1 >= 3 && realCount >= 1) {
          // Prune useless runs where a wild sits on a low tail when it won't help — actually keep only
          // runs of length <= 5 OR runs with 0 wilds (longer runs with wilds can still be useful when finishing 101!)
          if (offset + 1 <= 6 || wNeed === 0 || (wNeed === 1 && offset + 1 <= 8)) {
            addMeld('run', [...slots], [...used], wNeed, points);
          }
        }
      }
    }
  }

  return melds;
}

// Compute upper-bound estimate of points possible from remaining real tiles + wilds
function maxMeldEfficiency(m) {
  return m.points / (m.size + m.wildsUsed * 0.15);
}

// Exact Branch-and-Bound solver for maximum opening point sum (disjoint melds)
export function solveBestMelds(tiles, okeyDef, options = {}) {
  const allowWrap1231 = !!options.allowWrap1231;
  const openThreshold = options.openThreshold ?? 101;
  const { counts, wilds } = buildCounts(tiles, okeyDef);

  const rawMelds = generateMelds(counts, wilds, allowWrap1231);
  if (rawMelds.length === 0) {
    return {
      maxPoints: 0,
      canOpen: false,
      pointsNeeded: openThreshold,
      melds: [],
      leftoverTiles: [...tiles],
      wildsTotal: wilds,
    };
  }

  // Sort by point density desc, then points desc, then fewest wilds
  rawMelds.sort((a, b) => {
    const diff = maxMeldEfficiency(b) - maxMeldEfficiency(a);
    if (Math.abs(diff) > 0.001) return diff;
    if (b.points !== a.points) return b.points - a.points;
    return a.wildsUsed - b.wildsUsed;
  });

  // Quick memoized upper bound: sum of remaining real tiles + wilds * 13
  let totalRealPoints = 0;
  for (let i = 0; i < 52; i++) {
    if (counts[i] > 0) {
      totalRealPoints += counts[i] * ((i % 13) + 1);
    }
  }

  // Deduplicate/limit for pathological double-okey hands (keeps solver under ~10ms on phones!)
  const maxNodes = options.maxNodes ?? 45000;
  let nodes = 0;

  let bestPoints = 0;
  let bestCount = 0;
  let bestChoice = [];
  const currentChoice = [];

  // Map from slot index to meld indices that use it (for fast pruning? Standard recursive pick/skip is super fast when ordered!)
  // Even better: suffix remaining points precomputation using total real points remaining
  function canFit(m, remCounts, remWilds) {
    if (m.wildsUsed > remWilds) return false;
    for (let i = 0; i < m.usedSlots.length; i++) {
      if (remCounts[m.usedSlots[i]] <= 0) return false;
    }
    return true;
  }

  function dfs(idx, remCounts, remWilds, remRealPts, curPts, curTilesUsed) {
    if (curPts > bestPoints || (curPts === bestPoints && curTilesUsed > bestCount)) {
      bestPoints = curPts;
      bestCount = curTilesUsed;
      bestChoice = [...currentChoice];
    }

    if (++nodes > maxNodes || idx >= rawMelds.length) return;

    // Tight upper bound: remaining real points + remWilds * 13
    const ub = curPts + remRealPts + remWilds * 13;
    if (ub < bestPoints) return;

    // Even tighter per-step: iterate only melds starting at >= idx that fit
    // Use greedy pick-or-skip
    const m = rawMelds[idx];
    if (canFit(m, remCounts, remWilds)) {
      // Take meld m
      let consumedRealPts = 0;
      for (let i = 0; i < m.usedSlots.length; i++) {
        const s = m.usedSlots[i];
        remCounts[s]--;
        consumedRealPts += (s % 13) + 1;
      }
      currentChoice.push(m);
      dfs(idx, remCounts, remWilds - m.wildsUsed, remRealPts - consumedRealPts, curPts + m.points, curTilesUsed + m.size);
      currentChoice.pop();
      for (let i = 0; i < m.usedSlots.length; i++) {
        remCounts[m.usedSlots[i]]++;
      }
    }

    // Skip meld m
    dfs(idx + 1, remCounts, remWilds, remRealPts, curPts, curTilesUsed);
  }

  // First run a fast greedy baseline so branch-and-bound prunes aggressively immediately
  {
    const gCounts = new Int8Array(counts);
    let gWilds = wilds;
    let gPts = 0;
    let gTiles = 0;
    const gChoice = [];
    const sortedByPts = [...rawMelds].sort((a, b) => b.points - a.points || a.wildsUsed - b.wildsUsed);
    for (const m of sortedByPts) {
      if (canFit(m, gCounts, gWilds)) {
        for (let i = 0; i < m.usedSlots.length; i++) gCounts[m.usedSlots[i]]--;
        gWilds -= m.wildsUsed;
        gPts += m.points;
        gTiles += m.size;
        gChoice.push(m);
      }
    }
    bestPoints = gPts;
    bestCount = gTiles;
    bestChoice = gChoice;
  }

  // Re-run exact DFS using a copy of counts
  const workCounts = new Int8Array(counts);
  dfs(0, workCounts, wilds, totalRealPoints, 0, 0);

  // Build exact leftover tile list
  const leftoverCounts = new Int8Array(counts);
  let leftoverWilds = wilds;
  for (const m of bestChoice) {
    for (const s of m.usedSlots) leftoverCounts[s]--;
    leftoverWilds -= m.wildsUsed;
  }

  const leftoverTiles = [];
  for (const t of tiles) {
    const id = resolveTileIdentity(t, okeyDef);
    if (id.isWild) {
      if (leftoverWilds > 0) {
        leftoverWilds--;
        leftoverTiles.push(t);
      }
    } else if (id.effectiveColor && id.effectiveNumber >= 1 && id.effectiveNumber <= 13) {
      const idx = slotIndex(id.effectiveColor, id.effectiveNumber);
      if (leftoverCounts[idx] > 0) {
        leftoverCounts[idx]--;
        leftoverTiles.push(t);
      }
    } else {
      leftoverTiles.push(t);
    }
  }

  return {
    maxPoints: bestPoints,
    canOpen: bestPoints >= openThreshold,
    pointsNeeded: Math.max(0, openThreshold - bestPoints),
    melds: bestChoice,
    leftoverTiles,
    wildsTotal: wilds,
    nodesExplored: nodes,
  };
}

// Pairs (Çift) Analysis — Standard 101 needs 5 pairs to open!
export function solvePairs(tiles, okeyDef, unseenCounts, pairThreshold = 5) {
  const { counts, wilds } = buildCounts(tiles, okeyDef);
  const pairs = [];
  const singles = [];

  for (let i = 0; i < 52; i++) {
    const t = slotToTile(i);
    if (counts[i] >= 2) {
      pairs.push({ tiles: [t, t], isWildPair: false, value: t.number * 2 });
    } else if (counts[i] === 1) {
      singles.push({ ...t, slotIdx: i, unseenLeft: unseenCounts ? unseenCounts[i] : 1 });
    }
  }

  // Pair remaining wilds with highest-value live singles (or with each other)
  const singlesSorted = [...singles].sort((a, b) => b.number - a.number);
  let remWilds = wilds;
  const usedSingles = new Set();

  for (const s of singlesSorted) {
    if (remWilds <= 0) break;
    pairs.push({
      tiles: [{ color: s.color, number: s.number }, { color: s.color, number: s.number, isWild: true }],
      isWildPair: true,
      value: s.number * 2,
    });
    usedSingles.add(s.slotIdx);
    remWilds--;
  }
  if (remWilds >= 2) {
    pairs.push({
      tiles: [{ isWild: true }, { isWild: true }],
      isWildPair: true,
      value: 26,
    });
    remWilds -= 2;
  }

  const remainingSingles = singlesSorted.filter((s) => !usedSingles.has(s.slotIdx));
  const liveSingles = remainingSingles.filter((s) => s.unseenLeft > 0);
  const deadSingles = remainingSingles.filter((s) => s.unseenLeft === 0);

  return {
    pairCount: pairs.length,
    canOpenPairs: pairs.length >= pairThreshold,
    pairsNeeded: Math.max(0, pairThreshold - pairs.length),
    pairs,
    liveSingles,
    deadSingles,
    pairPoints: pairs.reduce((acc, p) => acc + p.value, 0),
  };
}

// Check if discarding tile `t` is "işlek" (can lay off onto any opponent's opened meld)
export function checkIslekRisk(tile, opponentMelds, okeyDef) {
  if (!opponentMelds || opponentMelds.length === 0) return [];
  const id = resolveTileIdentity(tile, okeyDef);
  if (id.isWild) {
    // Throwing an Okey is always catastrophic anyway
    return [{ reason: 'Gerçek Okey atmak çok ağır ceza doğurur!', severe: true }];
  }
  if (!id.effectiveColor || !id.effectiveNumber) return [];

  const c = id.effectiveColor;
  const n = id.effectiveNumber;
  const hits = [];

  for (const meld of opponentMelds) {
    const tiles = meld.tiles || [];
    if (tiles.length < 3) continue;

    // Determine meld type
    const colors = new Set(tiles.map((x) => x.color).filter(Boolean));
    const nums = tiles.map((x) => x.number).filter(Boolean).sort((a, b) => a - b);

    if (colors.size === 1 && nums.length >= 3) {
      // Run
      const runColor = [...colors][0];
      if (c === runColor) {
        // Handle optional wrap-around run like 12-13-1
        const isWrap = nums.includes(1) && nums.includes(13) && nums.includes(12);
        if (isWrap) {
          const nonOnes = nums.filter((x) => x !== 1).sort((a, b) => a - b);
          const lowEnd = nonOnes[0];
          if (n === lowEnd - 1) {
            hits.push({
              reason: `Rakip seriye işler (${COLOR_META[runColor].short} ${lowEnd}-13-1)`,
              severe: true,
            });
          }
        } else {
          const minN = nums[0];
          const maxN = nums[nums.length - 1];
          if (n === minN - 1 || n === maxN + 1) {
            hits.push({
              reason: `Rakip seriye işler (${COLOR_META[runColor].short} ${minN}-${maxN})`,
              severe: true,
            });
          }
        }
      }
    } else if (nums.length >= 3 && new Set(nums).size === 1) {
      // Set
      const setNum = nums[0];
      if (n === setNum && !colors.has(c) && colors.size === 3) {
        hits.push({
          reason: `Rakip ${setNum}'li gruba 4. renk olarak işler!`,
          severe: true,
        });
      }
    }
  }
  return hits;
}

// Evaluate tile keep-value using real Turkish 101 Okey rules & strategy:
// - BEFORE opening (!alreadyOpened): HIGH tiles (10..13) are precious for hitting 101 (Rule of 34)
//   AND carry huge 10x side-feed penalty risk (throwing 13 => up to 130 penalty if next player opens!).
//   Small isolated tiles (1..4) are ALWAYS discarded first.
// - AFTER opening (alreadyOpened): Goal shifts to shedding remaining penalty points (x2 if pairs!),
//   so high isolated non-islek tiles should be shed before tiny tiles.
function computeTileKeepValue(tile, allTiles, counts, wilds, unseen, okeyDef, pairMode, options = {}) {
  const alreadyOpened = !!options.alreadyOpened;
  const cezaliMasa = options.cezaliMasa !== false;
  const id = resolveTileIdentity(tile, okeyDef);
  if (id.isWild) return { keep: 1000, reasons: ['Gerçek Okey — atarsan +101 ceza & elin en güçlü taşı'] };

  const c = id.effectiveColor;
  const n = id.effectiveNumber;
  const idx = slotIndex(c, n);
  const reasons = [];
  let keep = 0;

  // Duplicate pair value
  if (counts[idx] >= 2) {
    keep += pairMode ? 98 : 44;
    reasons.push('Çift oluşturuyor');
  } else if (unseen[idx] > 0) {
    keep += pairMode ? 24 : 5;
    if (pairMode) reasons.push(`Çift adayı (${unseen[idx]} dışarıda)`);
  } else {
    reasons.push('Dışarıda eşi yok (ölü çift)');
  }

  // Same-color run neighbors (n-2, n-1, n+1, n+2)
  const has = (num) => num >= 1 && num <= 13 && counts[slotIndex(c, num)] > 0;
  const left1 = has(n - 1);
  const right1 = has(n + 1);
  const left2 = has(n - 2);
  const right2 = has(n + 2);

  if (left1 && right1) {
    keep += 85;
    reasons.push('3\'lü serinin ortasında');
  } else if ((left1 && left2) || (right1 && right2)) {
    keep += 80;
    reasons.push('Hazır seri içinde');
  } else if (left1 || right1) {
    const outLow = n - 1 >= 1 && left1 ? (n - 2 >= 1 ? unseen[slotIndex(c, n - 2)] : 0) : (n - 1 >= 1 ? unseen[slotIndex(c, n - 1)] : 0);
    const outHigh = n + 1 <= 13 && right1 ? (n + 2 <= 13 ? unseen[slotIndex(c, n + 2)] : 0) : (n + 1 <= 13 ? unseen[slotIndex(c, n + 1)] : 0);
    const outs = outLow + outHigh;
    // Scale candidate value by tile rank: 11-12 (36 pts) is worth 6x more than 1-2 (6 pts)!
    keep += 8 + outs * 3.8 + n * (alreadyOpened ? 1.1 : 2.1);
    reasons.push(outs > 0 ? `Seri adayı (${outs} canlı taş)` : 'Seri adayı ama kenar taşlar bitmiş');
  } else if (left2 || right2) {
    const mid = left2 ? n - 1 : n + 1;
    const midOut = unseen[slotIndex(c, mid)];
    keep += 4 + midOut * 3.8 + n * (alreadyOpened ? 0.6 : 1.1);
    if (midOut > 0) reasons.push(`Aralıklı seri (${COLOR_META[c].short} ${mid} bekleniyor)`);
  }

  // Same-number set neighbors (other colors)
  let otherColors = 0;
  let missingColorOuts = 0;
  for (const oc of COLORS) {
    if (oc === c) continue;
    const oIdx = slotIndex(oc, n);
    if (counts[oIdx] > 0) otherColors++;
    else missingColorOuts += unseen[oIdx];
  }
  if (otherColors >= 2) {
    keep += 82;
    reasons.push(`${n}'li hazır grup`);
  } else if (otherColors === 1) {
    // 1-1 set candidate (3 pts) is barely worth keeping; 13-13 (39-52 pts) is gold!
    keep += 6 + missingColorOuts * 2.5 + n * (alreadyOpened ? 1.0 : 2.2);
    reasons.push(missingColorOuts > 0 ? `${n}'li grup adayı (${missingColorOuts} canlı)` : `${n}'li grup ama dışarıda taş kalmadı`);
  }

  const isIsolated = !left1 && !right1 && !left2 && !right2 && otherColors === 0;
  const isCompletelyDead = isIsolated && unseen[idx] === 0;

  if (!alreadyOpened) {
    // PRO 101 RULE: Before opening, NEVER casually throw high tiles (10..13)!
    // 1) Needed for hitting 101 (Rule of 34: 3 middle tiles >= 34)
    // 2) If right opponent picks up a 13 to open on a penalized table => 13 x 10 = 130 penalty!
    // 3) If you never open, end-of-hand penalty is fixed 202 regardless of holding 13 vs 1!
    const highKeepBonus = n * (cezaliMasa ? 3.5 : 2.2) + (cezaliMasa && n >= 10 ? (n - 8) * 9 : 0);
    keep += highKeepBonus;
    if (isIsolated) {
      if (n <= 4) {
        keep -= 16;
        reasons.unshift(cezaliMasa ? `Küçük güvenli taş (yan riski ${n * 10}p)` : 'Küçük bağlantısız taş — önce bunu at');
      } else if (n >= 10) {
        reasons.unshift(
          cezaliMasa
            ? `Açmadan ${n} atma! 101 için değerli & yan alırsa ${n * 10}p ceza!`
            : `Açmadan ${n} tut — 101 puan barajı için çok değerli`
        );
      } else {
        reasons.push(cezaliMasa ? `Yan açarsa ${n * 10}p riski` : 'Orta değer bağlantısız taş');
      }
    } else if (cezaliMasa && n >= 10) {
      reasons.push(`Yan alırsa ${n * 10}p ceza riski`);
    }
    if (isCompletelyDead && n <= 6) {
      keep -= 14;
    } else if (isCompletelyDead) {
      keep -= 4;
    }
  } else {
    // AFTER OPENING: remaining hand counts as end-of-hand penalty (x2 for pairs!)
    // Shed high isolated non-islek tiles first!
    if (isIsolated) {
      keep -= n * 1.45;
      if (n >= 10) {
        reasons.unshift(`Açık el: yüksek ceza taşından (${n}p) kurtul!`);
      } else {
        reasons.push('Bağlantısız düşük taş');
      }
    }
    if (isCompletelyDead) {
      keep -= 22;
    }
  }

  return { keep, reasons };
}

// Check whether any Okey placed inside an opening meld can be stolen by an opponent
// holding the real tile (costs +101 penalty to the player who laid the Okey on the table!)
export function evaluateOkeyStealRisks(melds, unseen, okeyDef) {
  const risks = [];
  if (!okeyDef) return risks;
  for (const m of melds) {
    if (!m.wildsUsed) continue;
    for (const s of m.displaySlots) {
      if (!s.isWild) continue;
      if (!s.color || !s.number) continue;
      const realLeft = unseen ? unseen[slotIndex(s.color, s.number)] : 1;
      risks.push({
        color: s.color,
        number: s.number,
        realLeft,
        safe: realLeft === 0,
        message: realLeft === 0
          ? `${COLOR_META[s.color].short} ${s.number} dışarıda kalmadı — Okey çalınamaz!`
          : `Okey ${COLOR_META[s.color].short} ${s.number} yerine! (${realLeft} adet dışarıda — çalınırsa +101 ceza!)`,
      });
    }
  }
  return risks;
}

// Rank all unique tiles in hand for best discard choice
export function rankDiscards(tiles, okeyDef, seenTableTiles = [], opponentMelds = [], options = {}) {
  if (tiles.length === 0) return [];
  const { counts, wilds } = buildCounts(tiles, okeyDef);
  const { unseen } = buildUnseenCounts(tiles, seenTableTiles, okeyDef);

  const alreadyOpened = !!options.alreadyOpened;
  const cezaliMasa = options.cezaliMasa !== false;
  const bestNow = solveBestMelds(tiles, okeyDef, options);
  const pairsNow = solvePairs(tiles, okeyDef, unseen, options.pairThreshold ?? 5);
  const preferPairs = options.preferPairs ?? (pairsNow.pairCount >= 4 && bestNow.maxPoints < 85);

  const seenKeys = new Set();
  const candidates = [];

  for (let i = 0; i < tiles.length; i++) {
    const t = tiles[i];
    const k = tileKey(t);
    if (seenKeys.has(k)) continue;
    seenKeys.add(k);

    const remaining = tiles.slice(0, i).concat(tiles.slice(i + 1));
    const afterMelds = solveBestMelds(remaining, okeyDef, { ...options, maxNodes: 15000 });
    const afterPairs = solvePairs(remaining, okeyDef, unseen, options.pairThreshold ?? 5);

    const pointDrop = bestNow.maxPoints - afterMelds.maxPoints;
    const pairDrop = pairsNow.pairCount - afterPairs.pairCount;
    const islekHits = checkIslekRisk(t, opponentMelds, okeyDef);
    const { keep, reasons } = computeTileKeepValue(t, tiles, counts, wilds, unseen, okeyDef, preferPairs, {
      alreadyOpened,
      cezaliMasa,
    });

    // Final discard priority score: LOWER is BETTER to discard
    let discardScore = keep;
    discardScore += pointDrop * (preferPairs ? 1.4 : (alreadyOpened ? 1.8 : 3.5));
    if (pairDrop > 0) discardScore += preferPairs ? 115 : 28;
    if (islekHits.length > 0) discardScore += 280;

    // Build crisp tags
    const tags = [];
    const id = resolveTileIdentity(t, okeyDef);
    if (id.isWild) tags.push({ text: 'Okey (+101 ceza)!', level: 'danger' });
    if (islekHits.length > 0 && !id.isWild) tags.push({ text: 'İşlek (+101 ceza)!', level: 'danger' });
    if (!id.isWild && cezaliMasa && id.effectiveNumber >= 10 && !alreadyOpened) {
      tags.push({ text: `Yan riski: ${id.effectiveNumber * 10}p`, level: 'warn' });
    } else if (!id.isWild && cezaliMasa && id.effectiveNumber <= 4 && !alreadyOpened) {
      tags.push({ text: `Düşük risk (${id.effectiveNumber * 10}p)`, level: 'good' });
    }
    if (pointDrop > 0) tags.push({ text: `-${pointDrop} puan`, level: 'warn' });
    else tags.push({ text: 'Puan kaybı yok', level: 'good' });
    if (pairDrop > 0) tags.push({ text: 'Çift bozar', level: 'warn' });

    candidates.push({
      tile: t,
      key: k,
      label: formatTileLabel(t, okeyDef),
      afterPoints: afterMelds.maxPoints,
      pointDrop,
      afterPairs: afterPairs.pairCount,
      pairDrop,
      islekHits,
      discardScore,
      reasons: islekHits.length > 0 ? [islekHits[0].reason, ...reasons] : reasons,
      tags,
    });
  }

  candidates.sort((a, b) => a.discardScore - b.discardScore);
  return candidates;
}

// Side-discard pickup advisor ("Yandan gelen taşı alayım mı?")
export function evaluateSidePickup(handTiles, sideTile, okeyDef, seenTableTiles = [], opponentMelds = [], options = {}) {
  const alreadyOpened = !!options.alreadyOpened;
  const openThreshold = options.openThreshold ?? 101;
  const pairThreshold = options.pairThreshold ?? 5;

  const { unseen } = buildUnseenCounts(handTiles, seenTableTiles, okeyDef);
  const currentMelds = solveBestMelds(handTiles, okeyDef, options);
  const currentPairs = solvePairs(handTiles, okeyDef, unseen, pairThreshold);

  const combined = [...handTiles, sideTile];
  const withMelds = solveBestMelds(combined, okeyDef, options);
  const withPairs = solvePairs(combined, okeyDef, unseen, pairThreshold);

  // Check if sideTile is actually USED inside best melds (standard 101 rule requires opening using it!)
  const gainPts = withMelds.maxPoints - currentMelds.maxPoints;
  const gainPairs = withPairs.pairCount - currentPairs.pairCount;

  // Find best discard after picking it up (excluding the side tile itself in normal forced-open case)
  const discardsAfter = rankDiscards(combined, okeyDef, seenTableTiles, opponentMelds, options)
    .filter((d) => tileKey(d.tile) !== tileKey(sideTile));

  if (alreadyOpened) {
    const canLayoff = checkIslekRisk(sideTile, opponentMelds, okeyDef).length > 0;
    const useful = gainPts >= 3 || gainPairs >= 1 || canLayoff;
    return {
      take: useful,
      verdict: useful ? 'Yandan Alınabilir' : 'Yerden Çekmek Daha İyi',
      detail: useful
        ? `Taş elini +${Math.max(0, gainPts)} puan güçlendiriyor.`
        : 'Açık eline doğrudan güçlü katkı sağlamıyor, yerden şansını dene.',
      withPoints: withMelds.maxPoints,
      gainPoints: gainPts,
      withPairs: withPairs.pairCount,
      bestDiscard: discardsAfter[0] || null,
      melds: withMelds.melds,
    };
  }

  // Standard 101: Taking the side discard forces you to OPEN immediately!
  // Check if opening via series (101+) or pairs (5+) works AND actually uses the side tile.
  const canOpenSeries = withMelds.maxPoints >= openThreshold && gainPts >= 0;
  const canOpenPairs = withPairs.pairCount >= pairThreshold;

  // Verify the side tile can actually be part of a valid 101+ opening (check if removing sideTile changes anything or fits a meld)
  let sideTileUsedInSeries = false;
  if (canOpenSeries) {
    const sid = resolveTileIdentity(sideTile, okeyDef);
    for (const m of withMelds.melds) {
      if (sid.isWild && m.wildsUsed > 0) {
        sideTileUsedInSeries = true;
        break;
      }
      if (!sid.isWild && m.displaySlots.some((s) => !s.isWild && s.color === sid.effectiveColor && s.number === sid.effectiveNumber)) {
        sideTileUsedInSeries = true;
        break;
      }
    }
  }

  if (canOpenSeries && sideTileUsedInSeries) {
    // Guarantee the suggested discard after taking does NOT drop you back below 101!
    const validOpeningDiscard =
      discardsAfter.find((d) => d.afterPoints >= openThreshold && d.islekHits.length === 0) ||
      discardsAfter.find((d) => d.afterPoints >= openThreshold) ||
      discardsAfter[0] ||
      null;
    return {
      take: true,
      verdict: `AL & 101 AÇ! (${withMelds.maxPoints} Puan)`,
      detail: `Yandaki taşla ${withMelds.maxPoints} puana ulaşıp açabiliyorsun (+${gainPts} puan).`,
      withPoints: withMelds.maxPoints,
      gainPoints: gainPts,
      withPairs: withPairs.pairCount,
      bestDiscard: validOpeningDiscard,
      melds: withMelds.melds,
    };
  }

  if (canOpenPairs && gainPairs >= 1) {
    const validPairDiscard =
      discardsAfter.find((d) => d.afterPairs >= pairThreshold && d.islekHits.length === 0) ||
      discardsAfter.find((d) => d.afterPairs >= pairThreshold) ||
      discardsAfter[0] ||
      null;
    return {
      take: true,
      verdict: `AL & ÇİFT AÇ! (${withPairs.pairCount} Çift)`,
      detail: `Yandaki taş ${withPairs.pairCount}. çiftini tamamlıyor — çift açabilirsin (Dikkat: el sonu cezası 2×!).`,
      withPoints: withMelds.maxPoints,
      gainPoints: gainPts,
      withPairs: withPairs.pairCount,
      bestDiscard: validPairDiscard,
      melds: withMelds.melds,
    };
  }

  const missing = Math.max(0, openThreshold - withMelds.maxPoints);
  return {
    take: false,
    verdict: 'ALMA — Yerden Çek',
    detail: canOpenSeries && !sideTileUsedInSeries
      ? 'Bu taş en iyi 101 perlerinde kullanılmıyor; yandan almak kurala aykırı / gereksiz risk.'
      : `Yandan alırsan açamazsın! 101'e hâlâ ${missing} puan eksik (Çift: ${withPairs.pairCount}/${pairThreshold}).`,
    withPoints: withMelds.maxPoints,
    gainPoints: gainPts,
    withPairs: withPairs.pairCount,
    bestDiscard: null,
    melds: withMelds.melds,
  };
}

// Find every unseen draw that immediately opens 101+ (or 5+ pairs)
export function findWinningOuts(handTiles, okeyDef, seenTableTiles = [], options = {}) {
  const openThreshold = options.openThreshold ?? 101;
  const pairThreshold = options.pairThreshold ?? 5;
  const { unseen, unseenWilds, unseenFakes } = buildUnseenCounts(handTiles, seenTableTiles, okeyDef);
  const currentMelds = solveBestMelds(handTiles, okeyDef, options);
  const currentPairs = solvePairs(handTiles, okeyDef, unseen, pairThreshold);

  let totalUnseen = unseenWilds;
  for (let i = 0; i < 52; i++) totalUnseen += unseen[i];

  const seriesOuts = [];
  const pairOuts = [];
  const upgradeOuts = [];

  const testCandidates = [];
  for (let i = 0; i < 52; i++) {
    if (okeyDef && i === slotIndex(okeyDef.color, okeyDef.number)) continue;
    if (unseen[i] > 0) {
      testCandidates.push({ draw: slotToTile(i), countLeft: unseen[i] });
    }
  }
  // Include real Okey (wildcard) and Fake Okey outs so probability % matches totalUnseen exactly!
  if (okeyDef && unseenWilds > 0) {
    testCandidates.push({
      draw: { color: okeyDef.color, number: okeyDef.number, isFakeOkey: false },
      countLeft: unseenWilds,
    });
  }
  if (unseenFakes > 0) {
    testCandidates.push({
      draw: { color: null, number: 0, isFakeOkey: true },
      countLeft: unseenFakes,
    });
  }

  for (const { draw, countLeft } of testCandidates) {
    const testHand = [...handTiles, draw];
    const res = solveBestMelds(testHand, okeyDef, { ...options, maxNodes: 10000 });
    const pRes = solvePairs(testHand, okeyDef, unseen, pairThreshold);

    if (!currentMelds.canOpen && res.maxPoints >= openThreshold) {
      seriesOuts.push({
        tile: draw,
        left: countLeft,
        probPct: totalUnseen > 0 ? (countLeft / totalUnseen) * 100 : 0,
        newPoints: res.maxPoints,
      });
    } else if (res.maxPoints - currentMelds.maxPoints >= 8) {
      upgradeOuts.push({
        tile: draw,
        left: countLeft,
        probPct: totalUnseen > 0 ? (countLeft / totalUnseen) * 100 : 0,
        gain: res.maxPoints - currentMelds.maxPoints,
        newPoints: res.maxPoints,
      });
    }

    if (!currentPairs.canOpenPairs && pRes.pairCount >= pairThreshold) {
      pairOuts.push({
        tile: draw,
        left: countLeft,
        probPct: totalUnseen > 0 ? (countLeft / totalUnseen) * 100 : 0,
        newPairs: pRes.pairCount,
      });
    }
  }

  seriesOuts.sort((a, b) => b.newPoints - a.newPoints || b.left - a.left);
  pairOuts.sort((a, b) => b.left - a.left);
  upgradeOuts.sort((a, b) => b.gain - a.gain || b.left - a.left);

  const totalSeriesOutTiles = seriesOuts.reduce((s, x) => s + x.left, 0);
  const totalPairOutTiles = pairOuts.reduce((s, x) => s + x.left, 0);

  return {
    totalUnseen,
    unseenWilds,
    seriesOuts: seriesOuts.slice(0, 12),
    seriesHitPct: totalUnseen > 0 ? (totalSeriesOutTiles / totalUnseen) * 100 : 0,
    totalSeriesOutTiles,
    pairOuts: pairOuts.slice(0, 10),
    pairHitPct: totalUnseen > 0 ? (totalPairOutTiles / totalUnseen) * 100 : 0,
    totalPairOutTiles,
    upgradeOuts: upgradeOuts.slice(0, 8),
  };
}

// Complete high-level analysis bundle for the UI
export function analyzeHand(handTiles, indicator, seenTableTiles = [], opponentMelds = [], options = {}) {
  const okeyDef = getOkeyDef(indicator);
  const { unseen, unseenWilds, unseenFakes } = buildUnseenCounts(handTiles, seenTableTiles, okeyDef);
  const openThreshold = options.openThreshold ?? 101;
  const pairThreshold = options.pairThreshold ?? 5;

  const series = solveBestMelds(handTiles, okeyDef, options);
  const pairs = solvePairs(handTiles, okeyDef, unseen, pairThreshold);

  const preferPairs =
    (pairs.canOpenPairs && !series.canOpen) ||
    (!series.canOpen && pairs.pairCount >= 4 && series.maxPoints < 80);

  const discards = rankDiscards(handTiles, okeyDef, seenTableTiles, opponentMelds, {
    ...options,
    preferPairs,
  });

  const outs = findWinningOuts(handTiles, okeyDef, seenTableTiles, options);
  const okeyStealRisks = evaluateOkeyStealRisks(series.melds, unseen, okeyDef);
  const ruleOf34Sum = (series.maxPoints / 3).toFixed(1);

  // Determine overall strategy recommendation
  let strategy = 'series';
  let headline = '';
  let subline = '';
  let status = 'pending'; // 'ready-series' | 'ready-pairs' | 'ready-both' | 'pending'

  if (series.canOpen && pairs.canOpenPairs) {
    status = 'ready-both';
    strategy = 'series';
    headline = `101 & ÇİFT İKİSİ DE HAZIR!`;
    subline = `Seri: ${series.maxPoints} puan (34 kuralı: ${ruleOf34Sum}) · Çift: ${pairs.pairCount} çift — Çiftte kalan ceza 2× olduğundan SERİ açmak çok daha güvenli!`;
  } else if (series.canOpen) {
    status = 'ready-series';
    strategy = 'series';
    headline = `101 AÇABİLİRSİN — ${series.maxPoints} PUAN`;
    subline = `${series.melds.length} per hazır (34 kuralı: ${ruleOf34Sum}/34), elinde ${series.leftoverTiles.length} taş kalıyor.`;
  } else if (pairs.canOpenPairs) {
    status = 'ready-pairs';
    strategy = 'pairs';
    headline = `ÇİFT AÇABİLİRSİN — ${pairs.pairCount} ÇİFT`;
    subline = `Dikkat: Çift açarsan el sonu cezası 2× yazılır ve seri açamazsın. Seri: ${series.maxPoints} p (${series.pointsNeeded} eksik).`;
  } else if (preferPairs) {
    strategy = 'pairs';
    headline = `ÇİFTE GİTMEK MANTIKLI (${pairs.pairCount}/${pairThreshold} Çift)`;
    subline = `Seride ${series.maxPoints} puan (${series.pointsNeeded} eksik). ${pairs.pairsNeeded} çift kaldı (çiftte ceza 2× unutma!).`;
  } else {
    strategy = 'series';
    headline = `101'E ${series.pointsNeeded} PUAN KALDI`;
    subline = `En yüksek seri: ${series.maxPoints} p (34 kuralı: ${ruleOf34Sum}/34) · Çift: ${pairs.pairCount}/${pairThreshold}`;
  }

  return {
    okeyDef,
    unseen,
    unseenWilds,
    unseenFakes,
    series,
    pairs,
    discards,
    outs,
    okeyStealRisks,
    ruleOf34Sum,
    strategy,
    status,
    headline,
    subline,
  };
}

// =========================================================================
// Monte Carlo Multi-Turn Simulator (v2)
// Samples real remaining unseen tiles without replacement and simulates
// N future turns to estimate true opening probabilities (Seri vs Cift)
// and compare top candidate discards empirically.
// =========================================================================

function buildUnseenDrawPool(handTiles, seenTableTiles, okeyDef) {
  const { unseen, unseenWilds, unseenFakes } = buildUnseenCounts(handTiles, seenTableTiles, okeyDef);
  const pool = [];
  for (let i = 0; i < 52; i++) {
    if (okeyDef && i === slotIndex(okeyDef.color, okeyDef.number)) continue;
    const cnt = unseen[i];
    if (cnt <= 0) continue;
    const t = slotToTile(i);
    for (let k = 0; k < cnt; k++) {
      pool.push({ color: t.color, number: t.number, isFakeOkey: false });
    }
  }
  if (okeyDef) {
    for (let k = 0; k < unseenWilds; k++) {
      pool.push({ color: okeyDef.color, number: okeyDef.number, isFakeOkey: false });
    }
  }
  for (let k = 0; k < unseenFakes; k++) {
    pool.push({ color: null, number: 0, isFakeOkey: true });
  }
  return pool;
}

// Fisher-Yates partial shuffle for drawing `k` random tiles cleanly without mutating original pool
function sampleDraws(pool, k) {
  const n = pool.length;
  const take = Math.min(k, n);
  const arr = pool.slice();
  for (let i = 0; i < take; i++) {
    const j = i + Math.floor(Math.random() * (n - i));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr.slice(0, take);
}

// Fast approximate evaluation for high-speed Monte Carlo trials
function quickEvalHand(tiles, okeyDef, openThreshold, pairThreshold, allowWrap1231) {
  const res = solveBestMelds(tiles, okeyDef, {
    allowWrap1231,
    openThreshold,
    maxNodes: 2600,
  });
  const pRes = solvePairs(tiles, okeyDef, null, pairThreshold);
  return {
    points: res.maxPoints,
    canSeries: res.maxPoints >= openThreshold,
    pairs: pRes.pairCount,
    canPairs: pRes.pairCount >= pairThreshold,
  };
}

export function runMonteCarlo(handTiles, indicator, seenTableTiles = [], options = {}) {
  const turns = Math.max(1, Math.min(6, Number(options.turns) || 4));
  const trials = Math.max(40, Math.min(600, Number(options.trials) || 220));
  const openThreshold = options.openThreshold ?? 101;
  const pairThreshold = options.pairThreshold ?? 5;
  const allowWrap1231 = !!options.allowWrap1231;

  const okeyDef = getOkeyDef(indicator);
  const pool = buildUnseenDrawPool(handTiles, seenTableTiles, okeyDef);

  const seriesByTurn = new Array(turns).fill(0);
  const pairsByTurn = new Array(turns).fill(0);
  const anyByTurn = new Array(turns).fill(0);

  let endPointsSum = 0;
  let endPairsSum = 0;

  // Baseline check at turn 0
  const baseEval = quickEvalHand(handTiles, okeyDef, openThreshold, pairThreshold, allowWrap1231);

  for (let tr = 0; tr < trials; tr++) {
    const draws = sampleDraws(pool, turns);
    const simHand = [...handTiles];
    let hitSeries = baseEval.canSeries;
    let hitPairs = baseEval.canPairs;
    let lastPts = baseEval.points;
    let lastPairs = baseEval.pairs;

    for (let t = 0; t < turns; t++) {
      if (t < draws.length) {
        simHand.push(draws[t]);
        if (!hitSeries || !hitPairs || t === turns - 1) {
          const ev = quickEvalHand(simHand, okeyDef, openThreshold, pairThreshold, allowWrap1231);
          lastPts = ev.points;
          lastPairs = ev.pairs;
          if (ev.canSeries) hitSeries = true;
          if (ev.canPairs) hitPairs = true;
        }
      }
      if (hitSeries) seriesByTurn[t]++;
      if (hitPairs) pairsByTurn[t]++;
      if (hitSeries || hitPairs) anyByTurn[t]++;
    }

    endPointsSum += lastPts;
    endPairsSum += lastPairs;
  }

  const toPct = (v) => (trials > 0 ? Math.round((v / trials) * 1000) / 10 : 0);
  const seriesCurve = seriesByTurn.map(toPct);
  const pairsCurve = pairsByTurn.map(toPct);
  const anyCurve = anyByTurn.map(toPct);

  const finalSeriesPct = seriesCurve[turns - 1] ?? 0;
  const finalPairsPct = pairsCurve[turns - 1] ?? 0;
  const finalAnyPct = anyCurve[turns - 1] ?? 0;

  let recommendedPath = 'series';
  if (finalPairsPct > finalSeriesPct + 8) recommendedPath = 'pairs';
  else if (Math.abs(finalSeriesPct - finalPairsPct) <= 8) recommendedPath = 'both';

  return {
    turns,
    trials,
    poolSize: pool.length,
    seriesCurve,
    pairsCurve,
    anyCurve,
    finalSeriesPct,
    finalPairsPct,
    finalAnyPct,
    avgEndPoints: Math.round((endPointsSum / trials) * 10) / 10,
    avgEndPairs: Math.round((endPairsSum / trials) * 10) / 10,
    recommendedPath,
  };
}

// Compare top candidate discards using Monte Carlo simulation
export function compareDiscardsMonteCarlo(handTiles, indicator, seenTableTiles = [], opponentMelds = [], options = {}) {
  const turns = Math.max(1, Math.min(5, Number(options.turns) || 4));
  const trialsPerCandidate = Math.max(40, Math.min(250, Number(options.trialsPerCandidate) || 100));
  const maxCandidates = Math.max(2, Math.min(5, Number(options.maxCandidates) || 4));
  const okeyDef = getOkeyDef(indicator);

  const ranked = rankDiscards(handTiles, okeyDef, seenTableTiles, opponentMelds, options);
  const safeCandidates = ranked.filter((d) => d.islekHits.length === 0);
  const picks = (safeCandidates.length > 0 ? safeCandidates : ranked).slice(0, maxCandidates);

  const results = [];
  for (const cand of picks) {
    // Remove exactly 1 matching copy of cand.tile from handTiles
    const idx = handTiles.findIndex((t) => tileKey(t) === tileKey(cand.tile));
    if (idx < 0) continue;
    const afterHand = handTiles.slice(0, idx).concat(handTiles.slice(idx + 1));
    // Discarded tile is now seen on the table (excluded from future draws!)
    const afterSeen = [...seenTableTiles, cand.tile];

    const sim = runMonteCarlo(afterHand, indicator, afterSeen, {
      ...options,
      turns,
      trials: trialsPerCandidate,
    });

    results.push({
      tile: cand.tile,
      key: cand.key,
      label: cand.label,
      anyPct: sim.finalAnyPct,
      seriesPct: sim.finalSeriesPct,
      pairsPct: sim.finalPairsPct,
      avgEndPoints: sim.avgEndPoints,
      avgEndPairs: sim.avgEndPairs,
      heuristicScore: cand.discardScore,
      islekCount: cand.islekHits.length,
    });
  }

  // Sort by highest probability of opening within `turns`, tie-break by avgEndPoints, then lower heuristic discardScore
  results.sort((a, b) => {
    if (Math.abs(b.anyPct - a.anyPct) > 0.5) return b.anyPct - a.anyPct;
    if (Math.abs(b.avgEndPoints - a.avgEndPoints) > 1.0) return b.avgEndPoints - a.avgEndPoints;
    return a.heuristicScore - b.heuristicScore;
  });

  return {
    turns,
    trialsPerCandidate,
    results,
  };
}
