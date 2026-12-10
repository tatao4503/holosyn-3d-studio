// ---------------------------------------------------------------------------
// Thin walls — places a printer cannot lay down because the material is
// thinner than it can draw. From the centre of every triangle a ray goes
// straight in (against the face's outward normal) and stops at the far side
// of the wall; that distance is the wall there.
//
// The ray only needs to go as far as the limit: anything thicker passes, so
// the search stays local and large files stay quick. Only a hit on the back
// of the opposite wall counts — a face looking back at the ray means parts
// overlap there, and that is not a measurement of material.
// ---------------------------------------------------------------------------

const THIN_WALL_KEY = 'holosyn_min_wall_mm';
const thinWallState = { active: false, running: false, minMm: 0.8 };
let thinWallResult = null;  // { root, minMm, limit, count, area, total, thinnest, sampled, positions, ms }
let thinWallOverlay = null;
let thinWallRun = 0;        // newer runs make older ones drop their result

(() => {
    try {
        const saved = Number(localStorage.getItem(THIN_WALL_KEY));
        if (Number.isFinite(saved) && saved > 0) thinWallState.minMm = saved;
    } catch (e) { /* storage unavailable: keep the default */ }
})();

// Millimetres to the model's own units. With no known unit the numbers are
// taken as mm, as a slicer would read the saved STL.
function thinWallUnitsPerMm() {
    const { mmPerUnit, basis } = state.measurementScale || {};
    return mmPerUnit && basis !== 'none' ? 1 / mmPerUnit : 1;
}

// Uniform grid over the triangles, stored flat (cell start offsets + list).
function buildThinWallGrid(tris, cellSize) {
    const count = tris.length / 9;
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let o = 0; o < tris.length; o += 3) {
        for (let a = 0; a < 3; a++) {
            const v = tris[o + a];
            if (v < min[a]) min[a] = v;
            if (v > max[a]) max[a] = v;
        }
    }
    const dims = [0, 1, 2].map(a => Math.max(1, Math.ceil((max[a] - min[a]) / cellSize) + 1));
    const cellOf = (v, a) => Math.min(dims[a] - 1, Math.max(0, Math.floor((v - min[a]) / cellSize)));
    const counts = new Int32Array(dims[0] * dims[1] * dims[2] + 1);
    const span = (t, visit) => {
        const o = t * 9;
        const lo = [0, 1, 2].map(a => cellOf(Math.min(tris[o + a], tris[o + 3 + a], tris[o + 6 + a]), a));
        const hi = [0, 1, 2].map(a => cellOf(Math.max(tris[o + a], tris[o + 3 + a], tris[o + 6 + a]), a));
        for (let z = lo[2]; z <= hi[2]; z++)
            for (let y = lo[1]; y <= hi[1]; y++)
                for (let x = lo[0]; x <= hi[0]; x++) visit((z * dims[1] + y) * dims[0] + x);
    };
    for (let t = 0; t < count; t++) span(t, c => { counts[c + 1]++; });
    for (let c = 1; c < counts.length; c++) counts[c] += counts[c - 1];
    const list = new Int32Array(counts[counts.length - 1]);
    const fill = counts.slice(0, counts.length - 1);
    for (let t = 0; t < count; t++) span(t, c => { list[fill[c]++] = t; });
    return { min, dims, cellSize, start: counts, list, cellOf };
}

// Distance along the ray to the back of the opposite wall, or Infinity if
// nothing is met within maxDist (or the first thing met faces the ray).
function thinWallCast(tris, grid, stamp, mark, self, px, py, pz, dx, dy, dz, maxDist) {
    const { dims, cellOf, start, list } = grid;
    const ex = px + dx * maxDist, ey = py + dy * maxDist, ez = pz + dz * maxDist;
    const lo = [cellOf(Math.min(px, ex), 0), cellOf(Math.min(py, ey), 1), cellOf(Math.min(pz, ez), 2)];
    const hi = [cellOf(Math.max(px, ex), 0), cellOf(Math.max(py, ey), 1), cellOf(Math.max(pz, ez), 2)];
    let best = Infinity, bestFacing = 0;
    const eps = maxDist * 1e-4;
    for (let z = lo[2]; z <= hi[2]; z++) {
        for (let y = lo[1]; y <= hi[1]; y++) {
            for (let x = lo[0]; x <= hi[0]; x++) {
                const c = (z * dims[1] + y) * dims[0] + x;
                for (let i = start[c]; i < start[c + 1]; i++) {
                    const t = list[i];
                    if (t === self || stamp[t] === mark) continue;
                    stamp[t] = mark;
                    const o = t * 9;
                    // Möller–Trumbore
                    const e1x = tris[o + 3] - tris[o], e1y = tris[o + 4] - tris[o + 1], e1z = tris[o + 5] - tris[o + 2];
                    const e2x = tris[o + 6] - tris[o], e2y = tris[o + 7] - tris[o + 1], e2z = tris[o + 8] - tris[o + 2];
                    const qx = dy * e2z - dz * e2y, qy = dz * e2x - dx * e2z, qz = dx * e2y - dy * e2x;
                    const det = e1x * qx + e1y * qy + e1z * qz;
                    if (Math.abs(det) < 1e-20) continue;
                    const inv = 1 / det;
                    const sx = px - tris[o], sy = py - tris[o + 1], sz = pz - tris[o + 2];
                    const u = (sx * qx + sy * qy + sz * qz) * inv;
                    if (u < 0 || u > 1) continue;
                    const rx = sy * e1z - sz * e1y, ry = sz * e1x - sx * e1z, rz = sx * e1y - sy * e1x;
                    const v = (dx * rx + dy * ry + dz * rz) * inv;
                    if (v < 0 || u + v > 1) continue;
                    const d = (e2x * rx + e2y * ry + e2z * rz) * inv;
                    if (d <= eps || d >= best || d > maxDist) continue;
                    best = d;
                    // det = e1·(d × e2) = −d·(e1 × e2) = −d·n: its sign tells
                    // whether the ray met the face from the front or behind.
                    bestFacing = det;
                }
            }
        }
    }
    // det < 0 here means n·d > 0: the ray met the face from behind, i.e. it
    // crossed material to reach the far side of a wall.
    return best < Infinity && bestFacing < 0 ? best : Infinity;
}

async function runThinWallCheck() {
    const root = getPrintCheckRoot();
    if (!root) return;
    const run = ++thinWallRun;
    thinWallState.running = true;
    updateThinWallUi();
    const started = performance.now();
    const pace = makePrintCheckPacer();
    const tris = collectOverhangTriangles(root);
    const count = tris.length / 9;
    const limit = thinWallState.minMm * thinWallUnitsPerMm();

    let diag = 0;
    {
        const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
        for (let o = 0; o < tris.length; o += 3) for (let a = 0; a < 3; a++) {
            if (tris[o + a] < min[a]) min[a] = tris[o + a];
            if (tris[o + a] > max[a]) max[a] = tris[o + a];
        }
        diag = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
    }
    // Cells no smaller than the limit (a ray then spans at most two per
    // axis) and no more than ~160 along the longest side.
    const grid = buildThinWallGrid(tris, Math.max(limit, diag / 160));
    await pace();
    if (run !== thinWallRun) return;

    const stamp = new Int32Array(count);
    const marked = [];
    let area = 0, total = 0, thin = 0, sampled = 0, thinnest = Infinity;
    for (let t = 0; t < count; t++) {
        if ((t & 2047) === 0) {
            await pace();
            if (run !== thinWallRun) return;
        }
        const o = t * 9;
        const e1x = tris[o + 3] - tris[o], e1y = tris[o + 4] - tris[o + 1], e1z = tris[o + 5] - tris[o + 2];
        const e2x = tris[o + 6] - tris[o], e2y = tris[o + 7] - tris[o + 1], e2z = tris[o + 8] - tris[o + 2];
        const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
        const twice = Math.sqrt(nx * nx + ny * ny + nz * nz);
        if (twice === 0) continue;
        total += twice / 2;
        sampled++;
        const cx = (tris[o] + tris[o + 3] + tris[o + 6]) / 3;
        const cy = (tris[o + 1] + tris[o + 4] + tris[o + 7]) / 3;
        const cz = (tris[o + 2] + tris[o + 5] + tris[o + 8]) / 3;
        const d = thinWallCast(tris, grid, stamp, t + 1, t, cx, cy, cz, -nx / twice, -ny / twice, -nz / twice, limit);
        if (d < limit) {
            thin++;
            area += twice / 2;
            if (d < thinnest) thinnest = d;
            for (let k = 0; k < 9; k++) marked.push(tris[o + k]);
        }
    }
    if (run !== thinWallRun) return;
    thinWallState.running = false;
    thinWallResult = {
        root, minMm: thinWallState.minMm, limit, count: thin, area, total, sampled,
        thinnest, positions: marked, ms: performance.now() - started
    };
    buildThinWallOverlay();
    updateThinWallUi();
}

function clearThinWallOverlay() {
    if (!thinWallOverlay) return;
    if (thinWallOverlay.parent) thinWallOverlay.parent.remove(thinWallOverlay);
    thinWallOverlay.geometry.dispose();
    thinWallOverlay.material.dispose();
    thinWallOverlay = null;
}

function buildThinWallOverlay() {
    clearThinWallOverlay();
    if (!thinWallResult || !thinWallResult.positions.length || !scene) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(thinWallResult.positions, 3));
    thinWallOverlay = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
        // The renderer writes sRGB, so the colour goes in linear or it comes
        // out a shade lighter (this orange read as yellow). Opaque and outside
        // tone mapping so the white model under it does not wash it out.
        color: new THREE.Color(0xff9f0a).convertSRGBToLinear(),
        toneMapped: false,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -3,
        polygonOffsetUnits: -3
    }));
    thinWallOverlay.name = 'thin-wall-overlay';
    thinWallOverlay.matrixAutoUpdate = false;
    thinWallOverlay.renderOrder = 998;
    thinWallOverlay.raycast = () => {};
    scene.add(thinWallOverlay);
}

function setThinWallActive(on) {
    thinWallState.active = on;
    if (on) {
        runThinWallCheck();
    } else {
        thinWallRun++;
        thinWallState.running = false;
        thinWallResult = null;
        clearThinWallOverlay();
    }
    updateThinWallUi();
}

function syncThinWallOverlay() {
    if (!thinWallState.active) return;
    const root = getPrintCheckRoot();
    if (thinWallState.running) return;
    if (!thinWallResult || thinWallResult.root !== root) {
        // A different model came onto the bench: measure that one instead.
        thinWallResult = null;
        clearThinWallOverlay();
        if (root) runThinWallCheck(); else updateThinWallUi();
        return;
    }
    if (!thinWallOverlay) return;
    thinWallOverlay.visible = isNodeShownForPrint(root);
    root.updateMatrixWorld();
    thinWallOverlay.matrix.copy(root.matrixWorld);
    thinWallOverlay.matrixWorldNeedsUpdate = true;
    const wantPlanes = typeof sectionState !== 'undefined' && sectionState.active ? sectionPlanes : null;
    if (thinWallOverlay.material.clippingPlanes !== wantPlanes) {
        thinWallOverlay.material.clippingPlanes = wantPlanes;
        thinWallOverlay.material.needsUpdate = true;
    }
}

function formatThinWallMm(units) {
    const mm = units / thinWallUnitsPerMm();
    const { basis } = state.measurementScale || {};
    const known = basis && basis !== 'none';
    return `${mm.toFixed(2)} mm${known && basis !== 'gltf' ? '*' : ''}`;
}

function updateThinWallUi() {
    const ko = state.language === 'ko';
    const toggle = document.getElementById('btn-thin-wall-toggle');
    const input = document.getElementById('thin-wall-min');
    const readout = document.getElementById('thin-wall-readout');
    const title = document.getElementById('thin-wall-label');
    if (title) title.textContent = ko ? '가장 얇게 뽑을 수 있는 벽 (mm)' : 'Thinnest wall the printer can make (mm)';
    if (toggle) {
        toggle.setAttribute('aria-pressed', String(thinWallState.active));
        const label = toggle.querySelector('span');
        if (label) label.textContent = thinWallState.active ? (ko ? '얇은 벽 표시 끄기' : 'Hide thin walls') : (ko ? '얇은 벽 찾기' : 'Find thin walls');
    }
    if (input && document.activeElement !== input) input.value = String(thinWallState.minMm);
    if (!readout) return;
    const r = thinWallResult;
    if (!thinWallState.active) {
        readout.textContent = ko
            ? '삼각형마다 가운데에서 안쪽으로 곧장 들어가 맞은편 벽까지 잽니다. 이 값보다 얇은 곳을 주황색으로 칠합니다. 노즐 0.4mm로 벽 두 줄이면 0.8mm입니다.'
            : 'From the centre of each triangle, measures straight in to the far side of the wall; anything thinner than this turns orange. Two lines from a 0.4 mm nozzle make 0.8 mm.';
    } else if (thinWallState.running || !r) {
        readout.textContent = ko ? '재는 중…' : 'Measuring…';
    } else {
        const { mm } = orientedStlScale();
        const unitNote = mm ? '' : (ko ? ' 이 파일은 단위를 몰라 숫자를 mm로 보고 잽니다.' : ' This file has no unit, so its numbers are read as mm.');
        const share = r.total > 0 ? (r.area / r.total) * 100 : 0;
        readout.textContent = r.count
            ? (ko
                ? `${r.minMm}mm보다 얇은 곳: 삼각형 ${r.count.toLocaleString()}개 (겉넓이의 ${share.toFixed(1)}%), 가장 얇은 곳 ${formatThinWallMm(r.thinnest)}. ${r.sampled.toLocaleString()}곳을 재는 데 ${(r.ms / 1000).toFixed(1)}초.${unitNote}`
                : `Thinner than ${r.minMm} mm: ${r.count.toLocaleString()} triangles (${share.toFixed(1)}% of the surface), thinnest ${formatThinWallMm(r.thinnest)}. ${r.sampled.toLocaleString()} points in ${(r.ms / 1000).toFixed(1)} s.${unitNote}`)
            : (ko
                ? `${r.minMm}mm보다 얇은 곳은 없습니다 (${r.sampled.toLocaleString()}곳, ${(r.ms / 1000).toFixed(1)}초).${unitNote}`
                : `Nothing thinner than ${r.minMm} mm (${r.sampled.toLocaleString()} points, ${(r.ms / 1000).toFixed(1)} s).${unitNote}`);
    }
}

function initThinWallControls() {
    const toggle = document.getElementById('btn-thin-wall-toggle');
    const input = document.getElementById('thin-wall-min');
    if (toggle) toggle.addEventListener('click', () => setThinWallActive(!thinWallState.active));
    if (input) {
        input.value = String(thinWallState.minMm);
        // Re-measure once the number is settled, not on every keystroke.
        input.addEventListener('change', () => {
            const v = Number(input.value);
            if (!Number.isFinite(v) || v <= 0) { input.value = String(thinWallState.minMm); return; }
            thinWallState.minMm = v;
            try { localStorage.setItem(THIN_WALL_KEY, String(v)); } catch (e) { /* kept for this session */ }
            if (thinWallState.active) runThinWallCheck();
            else updateThinWallUi();
        });
    }
    updateThinWallUi();
}
