// HOLOSYN — print check
//
// The most common reason a print file fails is that its mesh is not a closed
// solid: a gap the exporter left (open edges), a seam where three faces meet
// (non-manifold edges), or a face turned inside out. Slicers react to these
// in different ways, so the bench counts them before the file goes anywhere,
// draws where they are, and gives the volume when — and only when — the
// shape is closed enough for a volume to mean something.
//
// Each mesh is checked on its own, because a multi-part print is several
// solids, and two parts touching is not a defect.
//
// Vertices are welded by position first: STL repeats every corner once per
// triangle, and glTF splits a corner wherever its normal or UV changes. An
// edge is "open" only if no other triangle shares those two positions.
//
// Classic script, shared global scope.

let printCheckResult = null;   // { root, parts: [...], totals, ms }
let printCheckRunning = false;
let printCheckShowEdges = true;
let printCheckLines = null;    // scene-level group, follows the model root

const PRINT_CHECK_EDGE_LIMIT = 50000; // drawn edges; counting has no limit

function getPrintCheckRoot() {
    return typeof getSectionRoot === 'function' ? getSectionRoot() : (activeModelGroup && activeModelGroup.children[0]) || null;
}

function printCheckYield() {
    return typeof yieldToBrowser === 'function' ? yieldToBrowser() : new Promise(resolve => setTimeout(resolve, 0));
}

// Every few thousand steps, give the page a moment if 40ms have passed, so a
// 200k-triangle print file does not freeze the bench for two seconds.
function makePrintCheckPacer() {
    let last = performance.now();
    return async () => {
        if (performance.now() - last < 40) return;
        await printCheckYield();
        last = performance.now();
    };
}

async function analyzePrintMesh(node, toRoot, weldStep) {
    const pace = makePrintCheckPacer();
    const geo = node.geometry;
    const pos = geo.attributes.position;
    const index = geo.index;
    const triCount = Math.floor((index ? index.count : pos.count) / 3);

    // Weld by position, in the root frame.
    const ids = new Int32Array(pos.count);
    const welded = [];
    const seen = new Map();
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(toRoot);
        const key = `${Math.round(v.x / weldStep)},${Math.round(v.y / weldStep)},${Math.round(v.z / weldStep)}`;
        let id = seen.get(key);
        if (id === undefined) {
            id = welded.length / 3;
            seen.set(key, id);
            welded.push(v.x, v.y, v.z);
        }
        ids[i] = id;
        if ((i & 4095) === 4095) await pace();
    }
    const n = welded.length / 3;

    // Each undirected edge: how many triangles use it, and whether the ones
    // that do walk it in opposite directions (as a consistently wound solid
    // does) or the same direction (one of them is turned over).
    const edgeCount = new Map();
    const edgeTurn = new Map();
    let degenerate = 0;
    let volume6 = 0;
    const addEdge = (a, b) => {
        const lo = a < b ? a : b, hi = a < b ? b : a;
        const key = lo * n + hi;
        edgeCount.set(key, (edgeCount.get(key) || 0) + 1);
        edgeTurn.set(key, (edgeTurn.get(key) || 0) + (a < b ? 1 : -1));
    };
    for (let t = 0; t < triCount; t++) {
        const i0 = index ? index.getX(t * 3) : t * 3;
        const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
        const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;
        const a = ids[i0], b = ids[i1], c = ids[i2];
        if (a === b || b === c || a === c) { degenerate++; continue; }
        addEdge(a, b); addEdge(b, c); addEdge(c, a);
        const ax = welded[a * 3], ay = welded[a * 3 + 1], az = welded[a * 3 + 2];
        const bx = welded[b * 3], by = welded[b * 3 + 1], bz = welded[b * 3 + 2];
        const cx = welded[c * 3], cy = welded[c * 3 + 1], cz = welded[c * 3 + 2];
        volume6 += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
        if ((t & 4095) === 4095) await pace();
    }

    let open = 0, nonManifold = 0, flipped = 0;
    const openEdges = [];
    const otherEdges = [];
    let step = 0;
    for (const [key, count] of edgeCount) {
        if ((++step & 4095) === 0) await pace();
        const lo = Math.floor(key / n), hi = key - lo * n;
        let bucket = null;
        if (count === 1) { open++; bucket = openEdges; }
        else if (count > 2) { nonManifold++; bucket = otherEdges; }
        else if (edgeTurn.get(key) !== 0) { flipped++; bucket = otherEdges; }
        if (bucket && openEdges.length + otherEdges.length < PRINT_CHECK_EDGE_LIMIT) {
            bucket.push(welded[lo * 3], welded[lo * 3 + 1], welded[lo * 3 + 2], welded[hi * 3], welded[hi * 3 + 1], welded[hi * 3 + 2]);
        }
    }

    const closed = open === 0 && nonManifold === 0 && flipped === 0;
    return {
        name: node.name || '',
        triangles: triCount,
        degenerate,
        open,
        nonManifold,
        flipped,
        closed,
        // Signed: negative means the whole solid is wound inside out.
        volume: closed ? volume6 / 6 : null,
        openEdges,
        otherEdges
    };
}

async function runPrintCheck() {
    const root = getPrintCheckRoot();
    if (!root || printCheckRunning) return;
    printCheckRunning = true;
    updatePrintCheckUi();
    const started = performance.now();
    await printCheckYield();

    root.updateMatrixWorld(true);
    const rootInverse = new THREE.Matrix4().copy(root.matrixWorld).invert();
    const size = new THREE.Box3();
    const tmp = new THREE.Box3();
    const meshes = [];
    root.traverse(node => {
        if (!node.isMesh || !node.geometry?.attributes?.position || node.isSkinnedMesh) return;
        const toRoot = new THREE.Matrix4().multiplyMatrices(rootInverse, node.matrixWorld);
        if (!node.geometry.boundingBox) node.geometry.computeBoundingBox();
        tmp.copy(node.geometry.boundingBox).applyMatrix4(toRoot);
        size.union(tmp);
        meshes.push({ node, toRoot });
    });
    const diag = size.isEmpty() ? 1 : size.getSize(new THREE.Vector3()).length();
    // Far below any printer's resolution, far above float rounding.
    const weldStep = Math.max(diag * 1e-6, 1e-9);

    const parts = [];
    for (const { node, toRoot } of meshes) {
        parts.push(await analyzePrintMesh(node, toRoot, weldStep));
        await printCheckYield();
        if (getPrintCheckRoot() !== root) { printCheckRunning = false; updatePrintCheckUi(); return; }
    }

    const totals = parts.reduce((t, p) => ({
        triangles: t.triangles + p.triangles,
        degenerate: t.degenerate + p.degenerate,
        open: t.open + p.open,
        nonManifold: t.nonManifold + p.nonManifold,
        flipped: t.flipped + p.flipped
    }), { triangles: 0, degenerate: 0, open: 0, nonManifold: 0, flipped: 0 });
    const allClosed = parts.length > 0 && parts.every(p => p.closed);
    totals.volume = allClosed ? parts.reduce((sum, p) => sum + p.volume, 0) : null;
    totals.inverted = parts.filter(p => p.closed && p.volume < 0).length;

    printCheckResult = { root, parts, totals, diag, ms: performance.now() - started };
    printCheckRunning = false;
    buildPrintCheckLines();
    updatePrintCheckUi();
    addConsoleLog(`[PRINT] ${parts.length} part(s), ${totals.open} open / ${totals.nonManifold} non-manifold / ${totals.flipped} flipped edges in ${Math.round(printCheckResult.ms)}ms.`, allClosed ? 'success' : 'info');
}

function clearPrintCheckLines() {
    if (!printCheckLines) return;
    if (printCheckLines.parent) printCheckLines.parent.remove(printCheckLines);
    printCheckLines.traverse(node => {
        if (node.geometry) node.geometry.dispose();
        if (node.material) node.material.dispose();
    });
    printCheckLines = null;
}

function buildPrintCheckLines() {
    clearPrintCheckLines();
    if (!printCheckResult || !scene) return;
    // concat, not push(...): a big open seam is more numbers than a call takes.
    const open = [].concat(...printCheckResult.parts.map(p => p.openEdges));
    const other = [].concat(...printCheckResult.parts.map(p => p.otherEdges));
    if (!open.length && !other.length) return;
    printCheckLines = new THREE.Group();
    printCheckLines.name = 'print-check-edges';
    printCheckLines.matrixAutoUpdate = false;
    // Thin bars, not lines: WebGL draws lines one pixel wide whatever the
    // width asked for, and a one-pixel red line vanished into the white
    // model's glow. Thickness follows the model's size, not the screen.
    const thickness = Math.max(printCheckResult.diag * 0.004, 1e-6);
    const up = new THREE.Vector3(0, 1, 0);
    const add = (list, color) => {
        const count = list.length / 6;
        if (!count) return;
        const bars = new THREE.InstancedMesh(
            new THREE.BoxGeometry(1, 1, 1),
            new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.95 }),
            count
        );
        const a = new THREE.Vector3(), b = new THREE.Vector3(), mid = new THREE.Vector3(), dir = new THREE.Vector3();
        const q = new THREE.Quaternion(), scale = new THREE.Vector3(), m = new THREE.Matrix4();
        for (let i = 0; i < count; i++) {
            a.fromArray(list, i * 6);
            b.fromArray(list, i * 6 + 3);
            dir.subVectors(b, a);
            const length = dir.length();
            if (length > 0) dir.divideScalar(length); else dir.copy(up);
            q.setFromUnitVectors(up, dir);
            mid.addVectors(a, b).multiplyScalar(0.5);
            scale.set(thickness, length + thickness, thickness);
            bars.setMatrixAt(i, m.compose(mid, q, scale));
        }
        bars.instanceMatrix.needsUpdate = true;
        bars.renderOrder = 998;
        bars.raycast = () => {};
        printCheckLines.add(bars);
    };
    add(open, 0xff3b30);   // open edges: red
    add(other, 0xffd60a);  // non-manifold or flipped: yellow
    scene.add(printCheckLines);
    syncPrintCheck();
}

// Every frame before drawing: keep the edge lines on the model as it turns,
// and drop a result that belongs to a model no longer on the bench.
function syncPrintCheck() {
    syncOverhangOverlay();
    if (typeof syncThinWallOverlay === 'function') syncThinWallOverlay();
    if (!printCheckResult) return;
    const root = getPrintCheckRoot();
    if (root !== printCheckResult.root) {
        printCheckResult = null;
        clearPrintCheckLines();
        updatePrintCheckUi();
        return;
    }
    if (!printCheckLines) return;
    printCheckLines.visible = printCheckShowEdges && isNodeShownForPrint(root);
    root.updateMatrixWorld();
    printCheckLines.matrix.copy(root.matrixWorld);
    printCheckLines.matrixWorldNeedsUpdate = true;
}

function isNodeShownForPrint(node) {
    for (let n = node; n; n = n.parent) {
        if (!n.visible) return false;
    }
    return true;
}

function formatPrintVolume(units3) {
    const { mmPerUnit, basis } = state.measurementScale || {};
    const abs = Math.abs(units3);
    if (!mmPerUnit || basis === 'none') return `${abs.toFixed(3)} u³`;
    const cm3 = abs * mmPerUnit * mmPerUnit * mmPerUnit / 1000;
    const text = cm3 >= 1 ? `${cm3.toFixed(2)} cm³` : `${(cm3 * 1000).toFixed(1)} mm³`;
    return basis === 'gltf' ? text : `${text}*`;
}

function updatePrintCheckUi() {
    updateOverhangUi();
    if (typeof updateThinWallUi === 'function') updateThinWallUi();
    const ko = state.language === 'ko';
    const status = document.getElementById('print-check-status');
    const body = document.getElementById('print-check-body');
    const run = document.getElementById('btn-print-check');
    const toggle = document.getElementById('btn-print-check-edges');
    const r = printCheckResult;
    if (run) {
        run.disabled = printCheckRunning;
        const label = run.querySelector('span');
        if (label) label.textContent = printCheckRunning ? (ko ? '점검 중…' : 'Checking…') : (r ? (ko ? '다시 점검' : 'Check again') : (ko ? '출력 점검' : 'Run print check'));
    }
    if (toggle) {
        const hasLines = !!printCheckLines;
        toggle.hidden = !hasLines;
        toggle.setAttribute('aria-pressed', String(printCheckShowEdges));
        const label = toggle.querySelector('span');
        if (label) label.textContent = printCheckShowEdges ? (ko ? '표시 끄기' : 'Hide edges') : (ko ? '표시 켜기' : 'Show edges');
    }
    if (status) {
        if (printCheckRunning) status.textContent = ko ? '점검 중' : 'CHECKING';
        else if (!r) status.textContent = ko ? '대기' : 'IDLE';
        else {
            const t = r.totals;
            const ok = t.open === 0 && t.nonManifold === 0 && t.flipped === 0 && t.inverted === 0;
            status.textContent = ok ? (ko ? '닫힘' : 'CLOSED') : (ko ? '문제 있음' : 'ISSUES');
            status.classList.toggle('is-ok', ok);
            status.classList.toggle('is-bad', !ok);
        }
    }
    if (!body) return;
    body.replaceChildren();
    const para = (text, cls) => {
        const p = document.createElement('p');
        if (cls) p.className = cls;
        p.textContent = text;
        body.appendChild(p);
    };
    if (!r) {
        para(ko
            ? '메쉬가 닫힌 물체인지 셉니다 — 열린 모서리, 세 면 이상 붙은 모서리, 뒤집힌 면. 닫혀 있으면 부피도 냅니다. 파일은 이 브라우저 밖으로 나가지 않습니다.'
            : 'Counts whether each mesh is a closed solid — open edges, edges shared by three or more faces, faces turned over — and gives the volume when it is closed. The file stays in this browser.');
        return;
    }
    const t = r.totals;
    const table = document.createElement('div');
    table.className = 'print-check-table';
    const row = (label, value, bad) => {
        const line = document.createElement('div');
        line.className = 'print-check-row' + (bad ? ' is-bad' : '');
        const a = document.createElement('span');
        a.textContent = label;
        const b = document.createElement('strong');
        b.textContent = value;
        line.append(a, b);
        table.appendChild(line);
    };
    const count = x => x.toLocaleString();
    row(ko ? '부품 · 삼각형' : 'Parts · triangles', `${r.parts.length} · ${count(t.triangles)}`, false);
    row(ko ? '열린 모서리 (빨강)' : 'Open edges (red)', t.open ? count(t.open) : (ko ? '없음' : 'none'), t.open > 0);
    row(ko ? '세 면 이상 붙은 모서리 (노랑)' : 'Shared by 3+ faces (yellow)', t.nonManifold ? count(t.nonManifold) : (ko ? '없음' : 'none'), t.nonManifold > 0);
    row(ko ? '방향이 엇갈린 모서리 (노랑)' : 'Faces turned over (yellow)', t.flipped ? count(t.flipped) : (ko ? '없음' : 'none'), t.flipped > 0);
    if (t.degenerate) row(ko ? '넓이 0인 삼각형' : 'Zero-area triangles', count(t.degenerate), false);
    if (t.volume !== null) {
        row(ko ? '부피' : 'Volume', formatPrintVolume(t.volume), false);
        if (t.inverted) row(ko ? '안팎이 뒤집힌 부품' : 'Parts inside out', count(t.inverted), true);
    } else {
        row(ko ? '부피' : 'Volume', ko ? '닫혀 있지 않아 셀 수 없음' : 'not closed — not computed', false);
    }
    body.appendChild(table);

    const troubled = r.parts.filter(p => !p.closed || (p.volume !== null && p.volume < 0));
    if (r.parts.length > 1 && troubled.length) {
        const list = troubled.slice(0, 6).map(p => {
            const issues = [];
            if (p.open) issues.push(ko ? `열림 ${count(p.open)}` : `${count(p.open)} open`);
            if (p.nonManifold) issues.push(ko ? `3면+ ${count(p.nonManifold)}` : `${count(p.nonManifold)} 3+`);
            if (p.flipped) issues.push(ko ? `엇갈림 ${count(p.flipped)}` : `${count(p.flipped)} turned`);
            if (p.volume !== null && p.volume < 0) issues.push(ko ? '안팎 뒤집힘' : 'inside out');
            return `${p.name || (ko ? '(이름 없음)' : '(unnamed)')} — ${issues.join(', ')}`;
        });
        if (troubled.length > 6) list.push(ko ? `외 ${troubled.length - 6}개` : `and ${troubled.length - 6} more`);
        para((ko ? '문제 있는 부품: ' : 'Parts with issues: ') + list.join(' / '), 'print-check-parts');
    }
    para(ko
        ? `열린 모서리는 면 하나에만 붙은 모서리로, 닫힌 물체라면 0이어야 합니다. 부품끼리 맞닿은 것은 문제로 세지 않습니다(부품마다 따로 셈). (${Math.round(r.ms)}ms)`
        : `An open edge belongs to one face only; a closed solid has none. Parts touching each other are not counted — each part is checked on its own. (${Math.round(r.ms)}ms)`,
        'print-check-note');
}

function initPrintCheckControls() {
    const run = document.getElementById('btn-print-check');
    const toggle = document.getElementById('btn-print-check-edges');
    if (run) run.addEventListener('click', () => { runPrintCheck(); });
    initOverhangControls();
    if (typeof initThinWallControls === 'function') initThinWallControls();
    if (toggle) toggle.addEventListener('click', () => {
        printCheckShowEdges = !printCheckShowEdges;
        syncPrintCheck();
        updatePrintCheckUi();
    });
    updatePrintCheckUi();
}

// ---------------------------------------------------------------------------
// Overhangs — faces that point down more steeply than the printer can bridge
// need support. Measured from the build direction the maker picks: glTF says
// +Y is up, STL and OBJ say nothing but slicers stand them on Z, so that is
// the default and it is shown, not hidden.
//
// A face lying flat on the lowest level is on the bed, not overhanging.
// ---------------------------------------------------------------------------

const overhangState = { active: false, up: null, angle: 45 };
let overhangResult = null;   // { root, up, angle, area, total, count, height }
let overhangDirections = null; // six { up, area, share, height } for the same angle
let overhangOverlay = null;  // scene-level mesh, follows the model root
let overhangPending = false;

function defaultOverhangUp(root) {
    const ext = root && root.userData ? root.userData.sourceExtension : null;
    return ext === 'stl' || ext === 'obj' ? '+z' : '+y';
}

// Triangles in the model's own frame, gathered once per model: moving the
// angle slider only re-reads them.
let overhangTriCache = null; // { root, tris: Float32Array }

function collectOverhangTriangles(root) {
    if (overhangTriCache && overhangTriCache.root === root) return overhangTriCache.tris;
    root.updateMatrixWorld(true);
    const inverse = new THREE.Matrix4().copy(root.matrixWorld).invert();
    const m = new THREE.Matrix4();
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    const parts = [];
    let total = 0;
    root.traverse(node => {
        if (!node.isMesh || !node.geometry?.attributes?.position || node.isSkinnedMesh) return;
        const pos = node.geometry.attributes.position;
        const index = node.geometry.index;
        const count = Math.floor((index ? index.count : pos.count) / 3);
        parts.push({ node, pos, index, count });
        total += count;
    });
    const tris = new Float32Array(total * 9);
    let o = 0;
    parts.forEach(({ node, pos, index, count }) => {
        m.multiplyMatrices(inverse, node.matrixWorld);
        // A mirrored part (negative scale) turns every face inside out.
        const mirrored = m.determinant() < 0;
        for (let t = 0; t < count; t++) {
            a.fromBufferAttribute(pos, index ? index.getX(t * 3) : t * 3).applyMatrix4(m);
            b.fromBufferAttribute(pos, index ? index.getX(t * 3 + 1) : t * 3 + 1).applyMatrix4(m);
            c.fromBufferAttribute(pos, index ? index.getX(t * 3 + 2) : t * 3 + 2).applyMatrix4(m);
            const second = mirrored ? c : b, third = mirrored ? b : c;
            tris[o++] = a.x; tris[o++] = a.y; tris[o++] = a.z;
            tris[o++] = second.x; tris[o++] = second.y; tris[o++] = second.z;
            tris[o++] = third.x; tris[o++] = third.y; tris[o++] = third.z;
        }
    });
    overhangTriCache = { root, tris };
    return tris;
}

// Up directions as the maker names them: '+z' means the file's +Z points
// away from the bed.
const OVERHANG_DIRECTIONS = ['+x', '-x', '+y', '-y', '+z', '-z'];

function parseOverhangUp(up) {
    const code = String(up || '+y');
    return { axis: 'xyz'.indexOf(code.slice(-1)), sign: code[0] === '-' ? -1 : 1 };
}

// Angle is measured from a vertical wall: a face needs support when it
// leans further than that towards the floor, i.e. -n·up > sin(angle).
function overhangLimit(angleDeg) {
    return Math.sin(THREE.MathUtils.degToRad(angleDeg));
}

function computeOverhangs(root, up, angleDeg) {
    const tris = collectOverhangTriangles(root);
    const { axis, sign } = parseOverhangUp(up);
    const limit = overhangLimit(angleDeg);

    let lowest = Infinity, highest = -Infinity;
    for (let k = axis; k < tris.length; k += 3) {
        const v = sign * tris[k];
        if (v < lowest) lowest = v;
        if (v > highest) highest = v;
    }
    const bedTolerance = Math.max((highest - lowest) * 1e-4, 1e-9);

    const marked = [];
    let area = 0, total = 0, count = 0;
    for (let o = 0; o < tris.length; o += 9) {
        const abx = tris[o + 3] - tris[o], aby = tris[o + 4] - tris[o + 1], abz = tris[o + 5] - tris[o + 2];
        const acx = tris[o + 6] - tris[o], acy = tris[o + 7] - tris[o + 1], acz = tris[o + 8] - tris[o + 2];
        const nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx;
        const twice = Math.sqrt(nx * nx + ny * ny + nz * nz);
        if (twice === 0) continue;
        const faceArea = twice / 2;
        total += faceArea;
        const down = -sign * (axis === 0 ? nx : axis === 1 ? ny : nz) / twice;
        if (down <= limit) continue;
        const top = Math.max(sign * tris[o + axis], sign * tris[o + 3 + axis], sign * tris[o + 6 + axis]);
        if (top - lowest <= bedTolerance) continue; // lying on the bed
        area += faceArea;
        count++;
        for (let k = 0; k < 9; k++) marked.push(tris[o + k]);
    }
    return { root, up, angle: angleDeg, area, total, count, height: highest - lowest, positions: marked };
}

// All six ways to stand the model, in one pass over the triangles: support
// area and print height for each, so the maker can pick before slicing.
function compareOverhangDirections(root, angleDeg) {
    const tris = collectOverhangTriangles(root);
    const limit = overhangLimit(angleDeg);
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let o = 0; o < tris.length; o += 3) {
        for (let a = 0; a < 3; a++) {
            const v = tris[o + a];
            if (v < min[a]) min[a] = v;
            if (v > max[a]) max[a] = v;
        }
    }
    const tol = [0, 1, 2].map(a => Math.max((max[a] - min[a]) * 1e-4, 1e-9));
    const plus = [0, 0, 0], minus = [0, 0, 0];
    let total = 0;
    for (let o = 0; o < tris.length; o += 9) {
        const abx = tris[o + 3] - tris[o], aby = tris[o + 4] - tris[o + 1], abz = tris[o + 5] - tris[o + 2];
        const acx = tris[o + 6] - tris[o], acy = tris[o + 7] - tris[o + 1], acz = tris[o + 8] - tris[o + 2];
        const n = [aby * acz - abz * acy, abz * acx - abx * acz, abx * acy - aby * acx];
        const twice = Math.sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
        if (twice === 0) continue;
        const faceArea = twice / 2;
        total += faceArea;
        for (let a = 0; a < 3; a++) {
            const c = n[a] / twice;
            if (c < -limit) {
                // Downward with +axis up; on the bed if it sits at the minimum.
                const top = Math.max(tris[o + a], tris[o + 3 + a], tris[o + 6 + a]);
                if (top - min[a] > tol[a]) plus[a] += faceArea;
            } else if (c > limit) {
                const bottom = Math.min(tris[o + a], tris[o + 3 + a], tris[o + 6 + a]);
                if (max[a] - bottom > tol[a]) minus[a] += faceArea;
            }
        }
    }
    return OVERHANG_DIRECTIONS.map(up => {
        const { axis, sign } = parseOverhangUp(up);
        const area = sign > 0 ? plus[axis] : minus[axis];
        const others = [0, 1, 2].filter(a => a !== axis);
        return {
            up, area, share: total > 0 ? area / total : 0, height: max[axis] - min[axis],
            footprint: others.map(a => max[a] - min[a])
        };
    });
}

// Standing the model the chosen way for a slicer: the up direction becomes
// +Z, the lowest point sits at z = 0 and the footprint is centred. Every map
// below is a proper rotation (determinant +1), so faces keep their winding.
const STL_UP_TO_Z = {
    '+z': (x, y, z) => [x, y, z],
    '-z': (x, y, z) => [x, -y, -z],
    '+y': (x, y, z) => [x, -z, y],
    '-y': (x, y, z) => [x, z, -y],
    '+x': (x, y, z) => [-z, y, x],
    '-x': (x, y, z) => [z, y, -x]
};

// STL has no unit; slicers read millimetres. A glTF (metres) or a size the
// maker typed is converted; a model whose unit is unknown keeps its numbers.
function orientedStlScale() {
    const { mmPerUnit, basis } = state.measurementScale || {};
    return mmPerUnit && basis !== 'none' ? { factor: mmPerUnit, mm: true } : { factor: 1, mm: false };
}

function buildOrientedStl(root, up) {
    const tris = collectOverhangTriangles(root);
    const turn = STL_UP_TO_Z[up] || STL_UP_TO_Z['+z'];
    const { factor, mm } = orientedStlScale();
    const out = new Float32Array(tris.length);
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let o = 0; o < tris.length; o += 3) {
        const p = turn(tris[o] * factor, tris[o + 1] * factor, tris[o + 2] * factor);
        for (let a = 0; a < 3; a++) {
            out[o + a] = p[a];
            if (p[a] < min[a]) min[a] = p[a];
            if (p[a] > max[a]) max[a] = p[a];
        }
    }
    const shift = [-(min[0] + max[0]) / 2, -(min[1] + max[1]) / 2, -min[2]];
    const count = out.length / 9;
    const buffer = new ArrayBuffer(84 + count * 50);
    const view = new DataView(buffer);
    const header = 'HOLOSYN oriented export, Z up';
    for (let i = 0; i < header.length; i++) view.setUint8(i, header.charCodeAt(i));
    view.setUint32(80, count, true);
    for (let t = 0; t < count; t++) {
        const o = t * 9, at = 84 + t * 50;
        const v = [0, 1, 2].map(k => [out[o + k * 3] + shift[0], out[o + k * 3 + 1] + shift[1], out[o + k * 3 + 2] + shift[2]]);
        const ab = [v[1][0] - v[0][0], v[1][1] - v[0][1], v[1][2] - v[0][2]];
        const ac = [v[2][0] - v[0][0], v[2][1] - v[0][1], v[2][2] - v[0][2]];
        let nx = ab[1] * ac[2] - ab[2] * ac[1], ny = ab[2] * ac[0] - ab[0] * ac[2], nz = ab[0] * ac[1] - ab[1] * ac[0];
        const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
        nx /= len; ny /= len; nz /= len;
        view.setFloat32(at, nx, true); view.setFloat32(at + 4, ny, true); view.setFloat32(at + 8, nz, true);
        for (let k = 0; k < 3; k++) {
            view.setFloat32(at + 12 + k * 12, v[k][0], true);
            view.setFloat32(at + 16 + k * 12, v[k][1], true);
            view.setFloat32(at + 20 + k * 12, v[k][2], true);
        }
        view.setUint16(at + 48, 0, true);
    }
    return { buffer, count, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]], mm };
}

// ---------------------------------------------------------------------------
// Standing up — will the model, set down this way and not stuck to the bed,
// stay put? It does if its centre of mass is above the patch it rests on.
// How far inside that patch the centre sits, against how high it is, is the
// tilt it survives before it tips.
//
// The centre of mass needs a closed solid. Closed is tested, not assumed: a
// closed mesh has the same signed volume from any origin, an open one does
// not, so the volume is taken from two corners of the box and compared.
// ---------------------------------------------------------------------------

let standCache = null; // { root, solid, dirs: { '+z': {...}, ... } }

function solidCentre(tris) {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let o = 0; o < tris.length; o += 3) for (let a = 0; a < 3; a++) {
        if (tris[o + a] < min[a]) min[a] = tris[o + a];
        if (tris[o + a] > max[a]) max[a] = tris[o + a];
    }
    const fromOrigin = origin => {
        let vol = 0, cx = 0, cy = 0, cz = 0;
        for (let o = 0; o < tris.length; o += 9) {
            const ax = tris[o] - origin[0], ay = tris[o + 1] - origin[1], az = tris[o + 2] - origin[2];
            const bx = tris[o + 3] - origin[0], by = tris[o + 4] - origin[1], bz = tris[o + 5] - origin[2];
            const qx = tris[o + 6] - origin[0], qy = tris[o + 7] - origin[1], qz = tris[o + 8] - origin[2];
            const v = (ax * (by * qz - bz * qy) - ay * (bx * qz - bz * qx) + az * (bx * qy - by * qx)) / 6;
            vol += v;
            cx += v * (ax + bx + qx) / 4;
            cy += v * (ay + by + qy) / 4;
            cz += v * (az + bz + qz) / 4;
        }
        return { vol, c: vol ? [cx / vol + origin[0], cy / vol + origin[1], cz / vol + origin[2]] : null };
    };
    const a = fromOrigin(min), b = fromOrigin(max);
    const diag = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
    const closed = a.vol > 0 && Math.abs(a.vol - b.vol) <= Math.abs(a.vol) * 1e-6
        && a.c && b.c && Math.hypot(a.c[0] - b.c[0], a.c[1] - b.c[1], a.c[2] - b.c[2]) <= diag * 1e-6;
    return { closed, centre: closed ? a.c : null, min, max };
}

// Andrew's monotone chain; points as [u, v].
function convexHull2(points) {
    const pts = points.slice().sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    if (pts.length < 3) return pts;
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lower = [], upper = [];
    for (const p of pts) {
        while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
        lower.push(p);
    }
    for (let i = pts.length - 1; i >= 0; i--) {
        const p = pts[i];
        while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
        upper.push(p);
    }
    return lower.slice(0, -1).concat(upper.slice(0, -1));
}

// Signed distance from p to the inside of a counter-clockwise hull:
// positive inside (to the nearest edge), negative outside.
function hullMargin(hull, p) {
    let inside = Infinity, outside = 0;
    for (let i = 0; i < hull.length; i++) {
        const a = hull[i], b = hull[(i + 1) % hull.length];
        const ex = b[0] - a[0], ey = b[1] - a[1];
        const len = Math.hypot(ex, ey) || 1;
        const side = (ex * (p[1] - a[1]) - ey * (p[0] - a[0])) / len;
        inside = Math.min(inside, side);
        if (side < 0) {
            // distance to the segment, for how far outside it is
            const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) / (len * len)));
            const d = Math.hypot(p[0] - (a[0] + ex * t), p[1] - (a[1] + ey * t));
            outside = Math.max(outside, d);
        }
    }
    return inside >= 0 ? inside : -outside;
}

function computeStanding(root) {
    if (standCache && standCache.root === root) return standCache;
    const tris = collectOverhangTriangles(root);
    const solid = solidCentre(tris);
    const dirs = {};
    if (solid.closed) {
        OVERHANG_DIRECTIONS.forEach(up => {
            const { axis, sign } = parseOverhangUp(up);
            const others = [0, 1, 2].filter(a => a !== axis);
            const extent = solid.max[axis] - solid.min[axis];
            const floor = sign > 0 ? solid.min[axis] : solid.max[axis];
            const tol = Math.max(extent * 1e-4, 1e-9);
            const contact = [];
            for (let o = 0; o < tris.length; o += 3) {
                if (Math.abs(tris[o + axis] - floor) <= tol) contact.push([tris[o + others[0]], tris[o + others[1]]]);
            }
            const hull = convexHull2(contact);
            const c = [solid.centre[others[0]], solid.centre[others[1]]];
            const height = Math.abs(solid.centre[axis] - floor);
            // What touches may be "three points" only by float noise (a pole
            // stored once per triangle). Judge by size, not by point count:
            // narrower than the tolerance is a line, smaller still a point.
            let reach = 0, area2 = 0;
            for (let i = 0; i < hull.length; i++) {
                const a = hull[i], b = hull[(i + 1) % hull.length];
                area2 += a[0] * b[1] - b[0] * a[1];
                for (let j = i + 1; j < hull.length; j++) reach = Math.max(reach, Math.hypot(hull[j][0] - a[0], hull[j][1] - a[1]));
            }
            const width = reach > 0 ? Math.abs(area2) / reach : 0;
            if (hull.length < 3 || reach <= tol || width <= tol) {
                dirs[up] = { kind: reach <= tol ? 'point' : 'line', stands: false, margin: 0, tipDeg: 0, height };
                return;
            }
            const margin = hullMargin(hull, c);
            dirs[up] = {
                kind: 'face', stands: margin > tol, margin, height,
                tipDeg: margin > 0 ? THREE.MathUtils.radToDeg(Math.atan2(margin, height)) : 0
            };
        });
    }
    standCache = { root, solid: solid.closed, dirs };
    return standCache;
}

function describeStanding(st, ko) {
    if (!st) return '';
    if (st.kind === 'point') return ko ? '한 점으로 닿음' : 'rests on a point';
    if (st.kind === 'line') return ko ? '한 줄로 닿음' : 'rests on a line';
    return st.stands ? (ko ? `서 있음 ${st.tipDeg.toFixed(0)}°` : `stands ${st.tipDeg.toFixed(0)}°`) : (ko ? '넘어짐' : 'tips over');
}

// The printer's build volume, typed once by the maker and kept in this
// browser. No model list: a wrong preset would be a confident guess.
const PRINT_BED_KEY = 'holosyn_print_bed';
let printBed = (() => {
    try {
        const saved = JSON.parse(localStorage.getItem(PRINT_BED_KEY) || 'null');
        if (saved && [saved.w, saved.d, saved.h].every(v => Number.isFinite(v) && v > 0)) return saved;
    } catch (e) { /* storage unavailable: start empty */ }
    return null;
})();

function setPrintBed(bed) {
    printBed = bed;
    try {
        if (bed) localStorage.setItem(PRINT_BED_KEY, JSON.stringify(bed));
        else localStorage.removeItem(PRINT_BED_KEY);
    } catch (e) { /* not remembered, still used this session */ }
}

// Does a model stood this way fit? The footprint may be turned a quarter on
// the bed; a diagonal placement is not tried. Sizes are in mm as the saved
// STL would be read by a slicer.
function checkBedFit(dir, bed) {
    const { factor } = orientedStlScale();
    const h = dir.height * factor;
    const [a, b] = dir.footprint.map(v => v * factor);
    const overH = Math.max(0, h - bed.h);
    const straight = Math.max(a - bed.w, b - bed.d, 0);
    const turned = Math.max(b - bed.w, a - bed.d, 0);
    const overFoot = Math.min(straight, turned);
    // Measurements carry float noise; a hundredth of a millimetre is a fit.
    const eps = 0.01;
    return { fits: overH <= eps && overFoot <= eps, overH: overH > eps ? overH : 0, overFoot: overFoot > eps ? overFoot : 0 };
}

let orientedStlNote = '';

function saveOrientedStl() {
    const root = getPrintCheckRoot();
    if (!root || !overhangState.active) return;
    const up = overhangState.up || defaultOverhangUp(root);
    const ko = state.language === 'ko';
    const built = buildOrientedStl(root, up);
    const base = String(root.userData.sourceName || root.name || 'model').replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'model';
    const label = up.toUpperCase();
    triggerBlobDownload(new Blob([built.buffer], { type: 'model/stl' }), ko ? `${base} (${label} 위).stl` : `${base} (${label} up).stl`);
    const dims = built.size.map(v => v.toFixed(1)).join(' × ');
    orientedStlNote = built.mm
        ? (ko ? `저장: ${label}를 위로 세운 STL, 삼각형 ${built.count.toLocaleString()}개, ${dims} mm (가로×세로×높이), 바닥 z=0.`
              : `Saved: STL with ${label} up, ${built.count.toLocaleString()} triangles, ${dims} mm (W×D×H), bed at z=0.`)
        : (ko ? `저장: ${label}를 위로 세운 STL, 삼각형 ${built.count.toLocaleString()}개, ${dims} (가로×세로×높이). 원래 파일에 단위가 없어 숫자를 그대로 두었습니다 — 슬라이서는 mm로 읽습니다.`
              : `Saved: STL with ${label} up, ${built.count.toLocaleString()} triangles, ${dims} (W×D×H). The source has no unit, so the numbers are kept as they are; slicers read them as mm.`);
    updateOverhangUi();
}

function clearOverhangOverlay() {
    if (!overhangOverlay) return;
    if (overhangOverlay.parent) overhangOverlay.parent.remove(overhangOverlay);
    overhangOverlay.geometry.dispose();
    overhangOverlay.material.dispose();
    overhangOverlay = null;
}

function buildOverhangOverlay() {
    clearOverhangOverlay();
    if (!overhangResult || !overhangResult.positions.length || !scene) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(overhangResult.positions, 3));
    overhangOverlay = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
        // Linear, because the renderer writes sRGB: as a raw hex this purple
        // came out pink.
        color: new THREE.Color(0xbf5af2).convertSRGBToLinear(),
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2
    }));
    overhangOverlay.name = 'overhang-overlay';
    overhangOverlay.matrixAutoUpdate = false;
    overhangOverlay.renderOrder = 997;
    overhangOverlay.raycast = () => {};
    scene.add(overhangOverlay);
}

function refreshOverhangs() {
    overhangPending = false;
    const root = getPrintCheckRoot();
    if (!overhangState.active || !root) return;
    if (!overhangState.up) overhangState.up = defaultOverhangUp(root);
    if (overhangResult && (overhangResult.root !== root || overhangResult.up !== overhangState.up)) orientedStlNote = '';
    overhangResult = computeOverhangs(root, overhangState.up, overhangState.angle);
    overhangDirections = compareOverhangDirections(root, overhangState.angle);
    buildOverhangOverlay();
    if (typeof scheduleIslandCheck === 'function') scheduleIslandCheck(root, overhangState.up);
    updateOverhangUi();
}

// Slider drags fire faster than a large mesh can be re-measured; one pass per
// frame is plenty.
function scheduleOverhangRefresh() {
    if (overhangPending) return;
    overhangPending = true;
    requestAnimationFrame(refreshOverhangs);
}

function setOverhangActive(on) {
    overhangState.active = on;
    if (on) {
        overhangState.up = null; // re-read the default from the model on the bench
        refreshOverhangs();
    } else {
        overhangResult = null;
        overhangDirections = null;
        standCache = null;
        orientedStlNote = '';
        overhangTriCache = null;
        clearOverhangOverlay();
        if (typeof clearIslands === 'function') clearIslands();
    }
    updateOverhangUi();
}

function syncOverhangOverlay() {
    if (!overhangState.active) return;
    const root = getPrintCheckRoot();
    if (!overhangResult || overhangResult.root !== root) {
        // A different model came onto the bench: measure that one instead.
        overhangState.up = null;
        if (root) refreshOverhangs(); else { overhangResult = null; clearOverhangOverlay(); updateOverhangUi(); }
        return;
    }
    if (typeof syncIslandMarkers === 'function') syncIslandMarkers();
    if (!overhangOverlay) return;
    overhangOverlay.visible = isNodeShownForPrint(root);
    root.updateMatrixWorld();
    overhangOverlay.matrix.copy(root.matrixWorld);
    overhangOverlay.matrixWorldNeedsUpdate = true;
    // Cut together with the model when the section view is on.
    const wantPlanes = typeof sectionState !== 'undefined' && sectionState.active ? sectionPlanes : null;
    if (overhangOverlay.material.clippingPlanes !== wantPlanes) {
        overhangOverlay.material.clippingPlanes = wantPlanes;
        overhangOverlay.material.needsUpdate = true;
    }
}

function formatPrintArea(units2) {
    const { mmPerUnit, basis } = state.measurementScale || {};
    if (!mmPerUnit || basis === 'none') return `${units2.toFixed(3)} u²`;
    const mm2 = units2 * mmPerUnit * mmPerUnit;
    const text = mm2 >= 100 ? `${(mm2 / 100).toFixed(2)} cm²` : `${mm2.toFixed(1)} mm²`;
    return basis === 'gltf' ? text : `${text}*`;
}

function updateOverhangUi() {
    const ko = state.language === 'ko';
    if (typeof updateIslandUi === 'function') updateIslandUi();
    const toggle = document.getElementById('btn-overhang-toggle');
    const range = document.getElementById('overhang-angle');
    const readout = document.getElementById('overhang-readout');
    const angleLabel = document.getElementById('overhang-angle-value');
    if (toggle) {
        toggle.setAttribute('aria-pressed', String(overhangState.active));
        const label = toggle.querySelector('span');
        if (label) label.textContent = overhangState.active ? (ko ? '서포트 표시 끄기' : 'Hide overhangs') : (ko ? '서포트 필요한 면 보기' : 'Show overhangs');
    }
    const dirs = overhangState.active ? overhangDirections : null;
    const standing = dirs && overhangResult ? computeStanding(overhangResult.root) : null;
    const fewest = dirs ? Math.min(...dirs.map(d => d.area)) : 0;
    const fewestTotal = dirs && overhangResult ? overhangResult.total : 0;
    document.querySelectorAll('.overhang-up-btn').forEach(btn => {
        const up = btn.getAttribute('data-up');
        const on = up === overhangState.up;
        btn.classList.toggle('active', on);
        btn.setAttribute('aria-pressed', String(on));
        btn.disabled = !overhangState.active;
        const d = dirs ? dirs.find(x => x.up === up) : null;
        // Within a thousandth of the surface counts as a tie for fewest.
        const best = !!d && d.area <= fewest + fewestTotal * 1e-3;
        btn.classList.toggle('fewest', best);
        const areaCell = btn.querySelector('.overhang-dir-area');
        const heightCell = btn.querySelector('.overhang-dir-height');
        const badge = btn.querySelector('.overhang-dir-best');
        if (areaCell) areaCell.textContent = d ? `${formatPrintArea(d.area)} · ${(d.share * 100).toFixed(1)}%` : '—';
        if (heightCell) heightCell.textContent = d ? `${ko ? '높이' : 'h'} ${formatMeasurementDistance(d.height)}` : '';
        if (badge) {
            badge.hidden = !best;
            badge.textContent = ko ? '가장 적음' : 'fewest';
        }
        const fitCell = btn.querySelector('.overhang-dir-fit');
        if (fitCell) {
            const fit = d && printBed ? checkBedFit(d, printBed) : null;
            const stand = d && standing && standing.solid ? standing.dirs[up] : null;
            const notes = [];
            if (fit) {
                const parts = [];
                if (fit.overH) parts.push(ko ? `높이 +${fit.overH.toFixed(1)}` : `height +${fit.overH.toFixed(1)}`);
                if (fit.overFoot) parts.push(ko ? `바닥 +${fit.overFoot.toFixed(1)}` : `bed +${fit.overFoot.toFixed(1)}`);
                notes.push(fit.fits ? (ko ? '들어감' : 'fits') : `${ko ? '넘침' : 'over'} ${parts.join(' · ')} mm`);
            }
            if (stand) notes.push(describeStanding(stand, ko));
            const islands = d && overhangResult && typeof islandCountFor === 'function' ? islandCountFor(overhangResult.root, up) : null;
            if (islands) notes.push(ko ? `공중 ${islands}곳` : `${islands} in mid-air`);
            fitCell.hidden = !notes.length;
            fitCell.textContent = notes.join(' · ');
            btn.classList.toggle('overflows', (!!fit && !fit.fits) || (!!stand && !stand.stands));
        }
    });
    if (range) {
        range.value = String(overhangState.angle);
        range.disabled = !overhangState.active;
    }
    if (angleLabel) angleLabel.textContent = `${overhangState.angle}°`;
    const upTitle = document.getElementById('overhang-up-label');
    const angleTitle = document.getElementById('overhang-angle-label');
    if (upTitle) upTitle.textContent = ko ? '위로 세울 방향 — 누르면 그 방향으로 칠함' : 'Up on the printer — pick one to paint it';
    if (angleTitle) angleTitle.textContent = ko ? '서포트 기준 각도' : 'Support angle';
    if (!readout) return;
    const r = overhangResult;
    if (!overhangState.active || !r) {
        readout.textContent = ko
            ? '출력할 때 위로 세울 방향을 고르면, 세로 벽에서 기준 각도보다 더 누운 아랫면(서포트가 필요한 곳)을 보라색으로 칠합니다. 바닥에 닿는 면은 빼고 셉니다.'
            : 'Pick the direction that points up on the printer; downward faces leaning further from vertical than the angle (where support is needed) turn purple. Faces on the bed are not counted.';
    } else {
        const share = r.total > 0 ? (r.area / r.total) * 100 : 0;
        const upName = r.up.toUpperCase();
        readout.textContent = r.count
            ? (ko
                ? `${upName}가 위일 때 세로 벽에서 ${r.angle}°보다 더 누운 아랫면: ${formatPrintArea(r.area)} (겉넓이의 ${share.toFixed(1)}%, 삼각형 ${r.count.toLocaleString()}개)`
                : `With ${upName} up, downward faces past ${r.angle}° from vertical: ${formatPrintArea(r.area)} (${share.toFixed(1)}% of the surface, ${r.count.toLocaleString()} triangles)`)
            : (ko ? `${upName}가 위일 때 세로 벽에서 ${r.angle}°보다 더 누운 아랫면은 없습니다.` : `With ${upName} up, no downward face leans past ${r.angle}° from vertical.`);
        const st = standing && standing.solid ? standing.dirs[r.up] : null;
        let standText;
        if (!standing || !standing.solid) {
            standText = ko ? '닫힌 물체가 아니라 무게중심을 셀 수 없어, 넘어지는지는 보지 않았습니다.' : 'Not a closed solid, so there is no centre of mass to judge standing by.';
        } else if (st.kind !== 'face') {
            standText = ko ? `세우면 바닥에 ${st.kind === 'point' ? '한 점' : '한 줄'}으로만 닿아, 붙이지 않으면 서 있지 못합니다.` : `Stood this way it touches the bed only along a ${st.kind}, so it cannot stand unattached.`;
        } else if (st.stands) {
            standText = ko
                ? `세우면 서 있습니다 — 무게중심이 닿는 면 가장자리에서 ${formatMeasurementDistance(st.margin)} 안쪽, ${st.tipDeg.toFixed(0)}°까지 기울어도 버팁니다 (붙이지 않았을 때).`
                : `It stands — the centre of mass is ${formatMeasurementDistance(st.margin)} inside the edge of what touches the bed; it survives a ${st.tipDeg.toFixed(0)}° tilt (unattached).`;
        } else {
            standText = ko
                ? `세우면 넘어집니다 — 무게중심이 닿는 면 밖으로 ${formatMeasurementDistance(-st.margin)} 나가 있습니다. 바닥에 붙이거나 다른 방향을 고르세요.`
                : `It tips over — the centre of mass is ${formatMeasurementDistance(-st.margin)} outside what touches the bed. Stick it down or pick another way.`;
        }
        readout.textContent += ' ' + standText;
    }
    if (range) range.setAttribute('aria-valuetext', `${overhangState.angle}°`);
    const bedTitle = document.getElementById('print-bed-label');
    if (bedTitle) bedTitle.textContent = ko ? '프린터 출력 공간 (mm) — 가로 × 세로 × 높이' : 'Printer build volume (mm) — W × D × H';
    const bedNote = document.getElementById('print-bed-note');
    if (bedNote) {
        const { mm } = orientedStlScale();
        bedNote.hidden = !printBed || mm || !overhangState.active;
        bedNote.textContent = ko
            ? '이 파일은 단위를 몰라, 숫자를 mm로 보고 견줍니다 — 저장한 STL을 슬라이서가 읽는 방식과 같습니다.'
            : 'This file has no unit, so its numbers are compared as mm — the same way a slicer reads the saved STL.';
    }
    const save = document.getElementById('btn-overhang-save-stl');
    const note = document.getElementById('overhang-save-note');
    if (save) {
        save.hidden = !overhangState.active || !r;
        const label = save.querySelector('span');
        const upName = r ? r.up.toUpperCase() : '';
        if (label) label.textContent = ko ? `${upName} 위로 세워 STL 저장` : `Save STL with ${upName} up`;
    }
    if (note) {
        note.hidden = !overhangState.active || !orientedStlNote;
        note.textContent = orientedStlNote;
    }
}

function initOverhangControls() {
    const toggle = document.getElementById('btn-overhang-toggle');
    const range = document.getElementById('overhang-angle');
    if (toggle) toggle.addEventListener('click', () => setOverhangActive(!overhangState.active));
    const save = document.getElementById('btn-overhang-save-stl');
    if (save) save.addEventListener('click', saveOrientedStl);
    const readBed = () => {
        const v = ['w', 'd', 'h'].map(k => Number(document.getElementById(`print-bed-${k}`)?.value));
        // All three or nothing: a half-typed size would judge against zero.
        setPrintBed(v.every(x => Number.isFinite(x) && x > 0) ? { w: v[0], d: v[1], h: v[2] } : null);
        updateOverhangUi();
    };
    ['w', 'd', 'h'].forEach(k => {
        const input = document.getElementById(`print-bed-${k}`);
        if (!input) return;
        // Filled once from what was remembered; after that the boxes belong
        // to the maker, half-typed or not.
        if (printBed) input.value = String(printBed[k]);
        input.addEventListener('input', readBed);
    });
    document.querySelectorAll('.overhang-up-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            overhangState.up = btn.getAttribute('data-up');
            refreshOverhangs();
        });
    });
    if (range) range.addEventListener('input', () => {
        overhangState.angle = Math.round(Number(range.value)) || 45;
        updateOverhangUi();
        scheduleOverhangRefresh();
    });
    updateOverhangUi();
}
