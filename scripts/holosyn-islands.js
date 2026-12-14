// ---------------------------------------------------------------------------
// Starts in mid-air — with the model stood the chosen way, places where a new
// piece of a layer has nothing under it: the printer would lay its first line
// on air. Overhang faces show slopes; this shows the starts a slope test can
// miss (a hanging tip, the flat bottom of a part held up only from above).
//
// Done the way a slicer sees it, not by looking for low points on the
// surface: low points mislead as soon as two parts overlap (an arm pushed
// into a post has a "lowest" face that is held by the post). So the model is
// sliced. Down each column of a grid over the footprint, the faces crossed
// are counted in and out — a face looking down is a way in, one looking up a
// way out — which gives the solid stretches of that column even where parts
// overlap. Then layer by layer, each connected piece of the slice either
// touches the layer below (within one cell, so a lean of one cell per layer
// is still "held") or it is a start in mid-air.
//
// The grid and the layer height are written next to the result: anything
// smaller than one cell can be missed.
// ---------------------------------------------------------------------------

const ISLAND_GRID = 200;         // cells along the longer side of the footprint
const ISLAND_LAYER_MM = 0.2;     // a common layer height
const ISLAND_MAX_LAYERS = 600;
const ISLAND_MARKER_LIMIT = 200; // drawn; counting has no limit
let islandResult = null;  // { root, up, solid, islands: [...], cell, layer, ms }
let islandRunning = false;
let islandRun = 0;
let islandCache = null;   // { root, solid, dirs: { '+z': result, ... } } — all six, filled in turn
let islandSweep = null;   // { root, first } of the slicing under way
let islandMarkers = null; // scene-level InstancedMesh, follows the model root

async function findIslands(root, up, run) {
    const started = performance.now();
    const pace = makePrintCheckPacer();
    const tris = collectOverhangTriangles(root);
    const { axis, sign } = parseOverhangUp(up);
    const [ua, va] = [0, 1, 2].filter(a => a !== axis);

    let lowest = Infinity, highest = -Infinity;
    let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
    for (let o = 0; o < tris.length; o += 3) {
        const h = sign * tris[o + axis];
        if (h < lowest) lowest = h;
        if (h > highest) highest = h;
        const u = tris[o + ua], v = tris[o + va];
        if (u < uMin) uMin = u;
        if (u > uMax) uMax = u;
        if (v < vMin) vMin = v;
        if (v > vMax) vMax = v;
    }
    const cell = Math.max(uMax - uMin, vMax - vMin, 1e-9) / ISLAND_GRID;
    const nu = Math.max(1, Math.ceil((uMax - uMin) / cell)), nv = Math.max(1, Math.ceil((vMax - vMin) / cell));
    const layer = Math.max(ISLAND_LAYER_MM * thinWallUnitsPerMm(), (highest - lowest) / ISLAND_MAX_LAYERS, 1e-9);
    const layers = Math.max(1, Math.ceil((highest - lowest) / layer));

    // Column samples sit a little off the cell centre, so they do not land
    // exactly on the shared edge of two faces of a regular mesh.
    const ju = 0.5 + 0.0031415, jv = 0.5 + 0.0027183;
    const hits = new Array(nu * nv);
    for (let o = 0; o < tris.length; o += 9) {
        if ((o & 0x3fff) === 0) {
            await pace();
            if (run !== islandRun) return null;
        }
        const u0 = tris[o + ua], v0 = tris[o + va], h0 = sign * tris[o + axis];
        const u1 = tris[o + 3 + ua], v1 = tris[o + 3 + va], h1 = sign * tris[o + 3 + axis];
        const u2 = tris[o + 6 + ua], v2 = tris[o + 6 + va], h2 = sign * tris[o + 6 + axis];
        // Signed projected area: its sign is the face's up component.
        const det = (u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0);
        const upSign = sign * (axis === 1 ? -1 : 1); // (u,v) = (y,z),(x,z),(x,y) keep or flip handedness
        const facing = det * upSign;
        if (Math.abs(det) < 1e-18) continue; // a wall standing straight up
        const step = facing < 0 ? 1 : -1;  // looking down: a way in
        const iLo = Math.max(0, Math.ceil((Math.min(u0, u1, u2) - uMin) / cell - ju));
        const iHi = Math.min(nu - 1, Math.floor((Math.max(u0, u1, u2) - uMin) / cell - ju));
        const jLo = Math.max(0, Math.ceil((Math.min(v0, v1, v2) - vMin) / cell - jv));
        const jHi = Math.min(nv - 1, Math.floor((Math.max(v0, v1, v2) - vMin) / cell - jv));
        for (let j = jLo; j <= jHi; j++) {
            const pv = vMin + (j + jv) * cell;
            for (let i = iLo; i <= iHi; i++) {
                const pu = uMin + (i + ju) * cell;
                const w1 = ((pu - u0) * (v2 - v0) - (u2 - u0) * (pv - v0)) / det;
                const w2 = ((u1 - u0) * (pv - v0) - (pu - u0) * (v1 - v0)) / det;
                if (w1 < 0 || w2 < 0 || w1 + w2 > 1) continue;
                const h = h0 + w1 * (h1 - h0) + w2 * (h2 - h0);
                const c = j * nu + i;
                (hits[c] || (hits[c] = [])).push(h, step);
            }
        }
    }

    // Solid stretches of each column, as [start, end, start, end, ...].
    const spans = new Array(nu * nv);
    for (let c = 0; c < hits.length; c++) {
        const list = hits[c];
        if (!list) continue;
        const order = [];
        for (let k = 0; k < list.length; k += 2) order.push(k);
        order.sort((a, b) => list[a] - list[b]);
        const out = [];
        let wind = 0;
        for (const k of order) {
            const before = wind;
            wind += list[k + 1];
            if (before <= 0 && wind > 0) out.push(list[k]);
            else if (before > 0 && wind <= 0) out.push(list[k]);
        }
        if (out.length % 2) out.pop();
        if (out.length) spans[c] = out;
    }
    await pace();
    if (run !== islandRun) return null;

    const cells = nu * nv;
    let prev = new Uint8Array(cells), cur = new Uint8Array(cells);
    const startOf = new Float64Array(cells);
    const cursor = new Int32Array(cells);
    const label = new Int32Array(cells);
    const stack = new Int32Array(cells);
    const islands = [];
    for (let k = 0; k < layers; k++) {
        if ((k & 15) === 0) {
            await pace();
            if (run !== islandRun) return null;
        }
        const z = lowest + (k + 0.5) * layer;
        for (let c = 0; c < cells; c++) {
            cur[c] = 0;
            const s = spans[c];
            if (!s) continue;
            let p = cursor[c];
            while (p < s.length && s[p + 1] <= z) p += 2;
            cursor[c] = p;
            if (p < s.length && s[p] <= z) { cur[c] = 1; startOf[c] = s[p]; }
        }
        label.fill(0);
        let next = 0;
        for (let c0 = 0; c0 < cells; c0++) {
            if (!cur[c0] || label[c0]) continue;
            next++;
            let top = 0, held = k === 0, count = 0, su = 0, sv = 0, bottom = Infinity;
            stack[top++] = c0;
            label[c0] = next;
            while (top) {
                const c = stack[--top];
                const i = c % nu, j = (c - i) / nu;
                count++;
                su += i; sv += j;
                if (startOf[c] < bottom) bottom = startOf[c];
                for (let dj = -1; dj <= 1; dj++) {
                    const y = j + dj;
                    if (y < 0 || y >= nv) continue;
                    for (let di = -1; di <= 1; di++) {
                        const x = i + di;
                        if (x < 0 || x >= nu) continue;
                        const n = y * nu + x;
                        if (!held && prev[n]) held = true;
                        if (cur[n] && !label[n]) { label[n] = next; stack[top++] = n; }
                    }
                }
            }
            if (!held) {
                islands.push({
                    height: bottom - lowest,
                    area: count * cell * cell,
                    u: uMin + (su / count + ju) * cell,
                    v: vMin + (sv / count + jv) * cell,
                    h: bottom
                });
            }
        }
        const swap = prev; prev = cur; cur = swap;
    }
    if (run !== islandRun) return null;
    islands.sort((a, b) => a.height - b.height);
    islands.forEach(isl => {
        const p = [0, 0, 0];
        p[ua] = isl.u; p[va] = isl.v; p[axis] = sign * isl.h;
        isl.position = p;
    });
    return { root, up, solid: true, islands, cell, layer, ms: performance.now() - started };
}

// The chosen direction first, so its marks come up at once; then the other
// five in turn, so the direction table can say where each would start in
// mid-air. Finished directions are kept until the model changes.
async function runIslandSweep(root, first) {
    const run = ++islandRun;
    islandSweep = { root, first };
    for (const up of [first, ...OVERHANG_DIRECTIONS.filter(d => d !== first)]) {
        if (islandCache.dirs[up]) continue;
        const result = await findIslands(root, up, run);
        if (!result) return; // a newer sweep took over
        islandCache.dirs[up] = result;
        if (up === first) showIslandsFor(up);
        updateOverhangUi(); // the table gains this direction's count
    }
    if (run === islandRun) islandSweep = null;
}

function showIslandsFor(up) {
    islandRunning = false;
    islandResult = islandCache.solid ? islandCache.dirs[up] : { root: islandCache.root, up, solid: false, islands: [] };
    buildIslandMarkers();
    updateIslandUi();
}

// Called whenever the overhang view re-measures; the angle does not change
// where a layer starts, so only a new model or a new direction re-slices —
// and a direction already sliced for this model is shown straight away.
function scheduleIslandCheck(root, up) {
    if (!root) return;
    if (!islandCache || islandCache.root !== root) {
        islandRun++;
        islandSweep = null;
        islandCache = { root, solid: computeStanding(root).solid, dirs: {} };
    }
    if (!islandCache.solid || islandCache.dirs[up]) {
        if (islandResult?.root !== root || islandResult?.up !== up || islandRunning) showIslandsFor(up);
        return;
    }
    if (islandSweep && islandSweep.root === root && islandSweep.first === up) return; // already on it
    islandRunning = true;
    islandResult = null;
    clearIslandMarkers();
    updateIslandUi();
    runIslandSweep(root, up);
}

// How many starts in mid-air for one direction, once that direction has
// been sliced; null while it has not (or cannot be).
function islandCountFor(root, up) {
    if (!islandCache || islandCache.root !== root || !islandCache.solid) return null;
    const r = islandCache.dirs[up];
    return r ? r.islands.length : null;
}

function clearIslands() {
    islandRun++;
    islandRunning = false;
    islandResult = null;
    islandCache = null;
    islandSweep = null;
    clearIslandMarkers();
    updateIslandUi();
}

function clearIslandMarkers() {
    if (!islandMarkers) return;
    if (islandMarkers.parent) islandMarkers.parent.remove(islandMarkers);
    islandMarkers.geometry.dispose();
    islandMarkers.material.dispose();
    islandMarkers = null;
}

function buildIslandMarkers() {
    clearIslandMarkers();
    const r = islandResult;
    if (!r || !r.islands.length || !scene) return;
    const tris = collectOverhangTriangles(r.root);
    let diag = 0;
    {
        const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
        for (let o = 0; o < tris.length; o += 3) for (let a = 0; a < 3; a++) {
            if (tris[o + a] < min[a]) min[a] = tris[o + a];
            if (tris[o + a] > max[a]) max[a] = tris[o + a];
        }
        diag = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
    }
    const shown = r.islands.slice(0, ISLAND_MARKER_LIMIT);
    const size = Math.max(diag * 0.03, r.cell * 1.5);
    islandMarkers = new THREE.InstancedMesh(
        new THREE.OctahedronGeometry(size, 0),
        new THREE.MeshBasicMaterial({
            // Linear in, because the renderer writes sRGB; drawn over the
            // model, since these sit underneath where the camera rarely is.
            color: new THREE.Color(0xff375f).convertSRGBToLinear(),
            toneMapped: false,
            depthTest: false,
            transparent: true,
            opacity: 0.95
        }),
        shown.length
    );
    const m = new THREE.Matrix4();
    shown.forEach((isl, i) => {
        m.makeTranslation(isl.position[0], isl.position[1], isl.position[2]);
        islandMarkers.setMatrixAt(i, m);
    });
    islandMarkers.instanceMatrix.needsUpdate = true;
    islandMarkers.name = 'island-markers';
    islandMarkers.matrixAutoUpdate = false;
    islandMarkers.renderOrder = 999;
    islandMarkers.raycast = () => {};
    scene.add(islandMarkers);
    syncIslandMarkers();
}

function syncIslandMarkers() {
    if (!islandMarkers || !islandResult) return;
    const root = islandResult.root;
    islandMarkers.visible = isNodeShownForPrint(root);
    root.updateMatrixWorld();
    islandMarkers.matrix.copy(root.matrixWorld);
    islandMarkers.matrixWorldNeedsUpdate = true;
}

function formatIslandLength(units) {
    const { mm } = orientedStlScale();
    return mm ? formatMeasurementDistance(units) : `${units.toFixed(2)} u`;
}

function updateIslandUi() {
    const ko = state.language === 'ko';
    const readout = document.getElementById('island-readout');
    if (!readout) return;
    readout.hidden = !overhangState.active;
    if (!overhangState.active) return;
    const r = islandResult;
    if (islandRunning || !r) {
        readout.textContent = ko ? '공중에서 시작하는 곳을 층마다 세는 중…' : 'Slicing for starts in mid-air…';
        return;
    }
    if (!r.solid) {
        readout.textContent = ko
            ? '닫힌 물체가 아니라 안과 밖을 가를 수 없어, 공중에서 시작하는 곳은 보지 않았습니다.'
            : 'Not a closed solid, so inside and outside cannot be told apart; starts in mid-air were not checked.';
        return;
    }
    const upName = r.up.toUpperCase();
    const how = ko
        ? ` 격자 ${formatIslandLength(r.cell)} · 층 ${formatIslandLength(r.layer)}로 잘라 봄 — 이보다 작은 것은 놓칠 수 있습니다 (${(r.ms / 1000).toFixed(1)}초).`
        : ` Sliced on a ${formatIslandLength(r.cell)} grid with ${formatIslandLength(r.layer)} layers — anything smaller can be missed (${(r.ms / 1000).toFixed(1)} s).`;
    const unitNote = orientedStlScale().mm ? '' : (ko ? ' 이 파일은 단위를 몰라 숫자를 mm로 보고 층 높이를 잡았습니다.' : ' This file has no unit, so its numbers were read as mm for the layer height.');
    if (!r.islands.length) {
        readout.textContent = (ko
            ? `${upName}가 위일 때 공중에서 시작하는 곳은 없습니다 — 층마다 아래층에 닿아 있습니다.`
            : `With ${upName} up, nothing starts in mid-air — every layer rests on the one below.`) + how + unitNote;
        return;
    }
    const heights = r.islands.slice(0, 3).map(isl => formatIslandLength(isl.height)).join(', ');
    const more = r.islands.length > 3 ? ' …' : '';
    readout.textContent = (ko
        ? `${upName}가 위일 때 공중에서 시작하는 곳 ${r.islands.length}곳 (빨간 표시, 바닥에서 ${heights}${more}) — 아래에 아무것도 없어 서포트 없이는 첫 줄이 허공에 놓입니다.`
        : `With ${upName} up, ${r.islands.length} place${r.islands.length > 1 ? 's' : ''} start in mid-air (red marks, at ${heights}${more} above the bed) — with nothing below, the first line goes down on air without support.`) + how + unitNote;
}
