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
    if (toggle) toggle.addEventListener('click', () => {
        printCheckShowEdges = !printCheckShowEdges;
        syncPrintCheck();
        updatePrintCheckUi();
    });
    updatePrintCheckUi();
}
