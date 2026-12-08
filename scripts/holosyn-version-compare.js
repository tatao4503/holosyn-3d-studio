// HOLOSYN — version overlay
//
// BENCH promised "두 버전 비교" while the only comparison in the app was A/B
// of presentation states, which refuses two different models outright. A
// maker's two versions are two files: v1.stl and v2.stl. This lays the second
// one over the first, translucent, on the same scale and the same origin, and
// reports how the bounding size changed on each axis.
//
// Same scale is the whole point. Each import is normally auto-fitted to the
// stage, which would make a v2 that grew 3mm look identical to v1. The ghost
// is a sibling of the main model that copies its transform every frame, so
// both read their raw file coordinates in one frame of reference. Files that
// share a CAD origin — the usual case for two exports of one part — line up
// exactly where they are the same and show where they are not.
//
// Split out of app.js. Classic script, shared global scope.

// State owned by this module.
let versionGhost = null;          // THREE.Group, sibling of the main model
let versionGhostInfo = null;      // { name, extension, size: {x,y,z}, basis }

const VERSION_GHOST_COLOR = 0xff9f0a;
const VERSION_GHOST_FILL = 0x5a3600;

function getVersionMainRoot() {
    if (!activeModelGroup) return null;
    return uploadedMeshGroup && uploadedMeshGroup.parent === activeModelGroup ? uploadedMeshGroup : null;
}

function parseVersionFile(file) {
    const ext = file.name.toLowerCase().split('.').pop();
    return file.arrayBuffer().then(buffer => {
        if (ext === 'stl') return { group: parseStl(buffer), ext };
        if (ext === 'obj') {
            const text = new TextDecoder('utf-8').decode(buffer);
            return { group: new THREE.OBJLoader().parse(text), ext };
        }
        if (ext === 'glb' || ext === 'gltf') {
            return new Promise((resolve, reject) => {
                new THREE.GLTFLoader().parse(buffer, '', gltf => resolve({ group: gltf.scene, ext }), err => {
                    reject(err instanceof Error ? err : new Error(String(err)));
                });
            });
        }
        throw new Error(`Unsupported format: .${ext}`);
    });
}

function unitBasisForExtension(ext) {
    return (ext === 'glb' || ext === 'gltf') ? 'gltf' : 'none';
}

function clearVersionGhost(options = {}) {
    if (versionGhost) {
        if (versionGhost.parent) versionGhost.parent.remove(versionGhost);
        if (typeof disposeHierarchy === 'function') disposeHierarchy(versionGhost);
    }
    versionGhost = null;
    versionGhostInfo = null;
    versionDeviation = null;
    versionDeviationMarker = null;
    updateVersionCompareUi();
    if (!options.silent) addConsoleLog('[VERSION] Comparison cleared.', 'info');
}

async function loadVersionGhost(file) {
    const ko = state.language === 'ko';
    const mainRoot = getVersionMainRoot();
    if (!mainRoot || !mainRoot.userData?.sourceSize) {
        showNotification(
            ko ? '먼저 기준 파일을 여세요' : 'Open the First Version First',
            ko ? '비교하려면 기준이 될 파일을 먼저 불러온 뒤, 비교할 버전을 고르세요.' : 'Load the version to compare against first, then pick the one to lay over it.'
        );
        return false;
    }
    let parsed;
    try {
        parsed = await parseVersionFile(file);
    } catch (err) {
        console.error('Version compare parse failed', err);
        showNotification(
            ko ? '비교 파일을 읽지 못했습니다' : 'Could Not Read That File',
            ko ? '.glb · .gltf · .obj · .stl 중 하나인지, 손상되지 않았는지 확인하세요.' : 'Check that it is a .glb, .gltf, .obj or .stl and not damaged.'
        );
        return false;
    }

    clearVersionGhost({ silent: true });

    const inner = parsed.group;
    inner.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(inner);
    if (box.isEmpty()) {
        showNotification(ko ? '그릴 것이 없습니다' : 'Nothing to Draw', ko ? '이 파일에는 형상이 없습니다.' : 'This file contains no geometry.');
        return false;
    }
    const size = new THREE.Vector3();
    box.getSize(size);

    // The overlay has to show where the versions differ, so it must not hide
    // the first one. A bright fill crossed the bloom threshold and glowed into
    // a solid block over v1; the fill is now dark enough to stay under it and
    // the outline carries the shape.
    const ghostMaterial = new THREE.MeshBasicMaterial({
        color: VERSION_GHOST_FILL,
        transparent: true,
        opacity: 0.16,
        depthWrite: false
    });
    const edgeMaterial = new THREE.LineBasicMaterial({ color: VERSION_GHOST_COLOR, transparent: true, opacity: 0.95 });
    const edges = [];
    inner.traverse(node => {
        if (!node.isMesh) return;
        node.material = ghostMaterial;
        node.renderOrder = 10;
        edges.push(node);
    });
    edges.forEach(mesh => {
        const outline = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, 30), edgeMaterial);
        outline.renderOrder = 11;
        mesh.add(outline);
    });

    versionGhost = new THREE.Group();
    versionGhost.name = 'version-ghost';
    versionGhost.userData.isVersionGhost = true;
    versionGhost.add(inner);
    activeModelGroup.add(versionGhost);

    versionGhostInfo = {
        name: file.name,
        extension: parsed.ext,
        size: { x: size.x, y: size.y, z: size.z },
        basis: unitBasisForExtension(parsed.ext)
    };
    syncVersionGhost();
    updateVersionCompareUi();
    addConsoleLog(`[VERSION] Overlaying ${file.name} on the same scale and origin.`, 'success');
    return true;
}

// Called from the render loop. Copies the main model's transform so the
// ghost follows auto-fit, the spawn animation and the scale tuner. When the
// main model is replaced, clearActiveScene has already detached the ghost;
// the comparison ends with it rather than hanging over a different file.
function syncVersionGhost() {
    if (!versionGhost) return;
    const mainRoot = getVersionMainRoot();
    if (!versionGhost.parent || !mainRoot) {
        clearVersionGhost({ silent: true });
        return;
    }
    versionGhost.position.copy(mainRoot.position);
    versionGhost.quaternion.copy(mainRoot.quaternion);
    versionGhost.scale.copy(mainRoot.scale);
}

// Exports and the archive thumbnail are of the model, not of the comparison.
function withVersionGhostHidden(work) {
    if (!versionGhost || !versionGhost.visible) return work();
    versionGhost.visible = false;
    const restore = () => { if (versionGhost) versionGhost.visible = true; };
    try {
        const result = work();
        if (result && typeof result.then === 'function') {
            return result.finally(restore);
        }
        restore();
        return result;
    } catch (err) {
        restore();
        throw err;
    }
}

// When can the overlay speak in millimetres?
//   exact   — both files are glTF, whose spec fixes the unit at one metre.
//   assumed — the maker set the main model's real size, and the other file
//             states no unit either; the set scale is applied to both, which
//             holds only if the two were exported in the same units.
//   units   — anything else. Sizes stay in each file's own units.
function versionScaleMode() {
    const mainBasis = state.measurementScale?.basis || 'none';
    const ghostBasis = versionGhostInfo?.basis || 'none';
    if (mainBasis === 'gltf' && ghostBasis === 'gltf') return 'exact';
    if (mainBasis === 'user' && ghostBasis === 'none') return 'assumed';
    return 'units';
}

function formatVersionSize(units) {
    return versionScaleMode() === 'units' ? `${units.toFixed(3)} u` : formatMeasurementDistance(units);
}

// Subtracting sizes is only meaningful when both are in the same unit.
// Across a metre-based glTF and a unitless STL it would be a made-up number.
function versionDeltaComparable() {
    if (versionScaleMode() !== 'units') return true;
    const mainBasis = state.measurementScale?.basis || 'none';
    return (versionGhostInfo?.basis || 'none') === mainBasis;
}

function describeVersionDelta(mainSize, ghostSize) {
    const comparable = versionDeltaComparable();
    return ['x', 'y', 'z'].map(axis => {
        const delta = ghostSize[axis] - mainSize[axis];
        const scale = Math.max(Math.abs(mainSize[axis]), Math.abs(ghostSize[axis]), 1e-9);
        // Below a ten-thousandth of the size is float noise from two exports of
        // the same geometry, not a design change.
        const same = Math.abs(delta) / scale < 1e-4;
        return {
            axis: axis.toUpperCase(),
            main: formatVersionSize(mainSize[axis]),
            ghost: formatVersionSize(ghostSize[axis]),
            comparable,
            delta: !comparable || same ? null : `${delta > 0 ? '+' : '−'}${formatVersionSize(Math.abs(delta))}`
        };
    });
}

function updateVersionCompareUi() {
    const status = document.getElementById('version-compare-status');
    const body = document.getElementById('version-compare-body');
    const clearBtn = document.getElementById('btn-version-compare-clear');
    if (!status || !body) return;
    const ko = state.language === 'ko';
    body.replaceChildren();
    if (clearBtn) clearBtn.hidden = !versionGhost;

    if (!versionGhost || !versionGhostInfo) {
        status.textContent = ko ? '대기' : 'IDLE';
        const hint = document.createElement('p');
        hint.textContent = ko
            ? '기준 파일을 연 상태에서 다른 버전을 고르면, 같은 축척·같은 원점으로 겹쳐 보여주고 축별 크기 차이를 알려줍니다.'
            : 'With one version open, pick another and it is laid over it on the same scale and origin, with the size change per axis.';
        body.appendChild(hint);
        return;
    }

    const mainRoot = getVersionMainRoot();
    const mainSize = mainRoot?.userData?.sourceSize;
    status.textContent = ko ? '겹쳐보는 중' : 'OVERLAY';

    const name = document.createElement('p');
    name.className = 'version-compare-file';
    name.textContent = ko
        ? `주황 = ${versionGhostInfo.name}`
        : `Orange = ${versionGhostInfo.name}`;
    body.appendChild(name);
    if (!mainSize) return;

    const table = document.createElement('div');
    table.className = 'version-compare-table';
    const rows = describeVersionDelta(mainSize, versionGhostInfo.size);
    rows.forEach(row => {
        const line = document.createElement('div');
        line.className = 'version-compare-row' + (row.delta ? ' is-changed' : '') + (row.comparable ? '' : ' is-incomparable');
        const axis = document.createElement('span');
        axis.textContent = row.axis;
        const values = document.createElement('span');
        values.textContent = `${row.main} → ${row.ghost}`;
        const delta = document.createElement('strong');
        delta.textContent = !row.comparable
            ? (ko ? '단위 다름' : 'units differ')
            : (row.delta || (ko ? '같음' : 'same'));
        line.append(axis, values, delta);
        table.appendChild(line);
    });
    body.appendChild(table);

    const mode = versionScaleMode();
    const mainBasis = state.measurementScale?.basis || 'none';
    let noteText = '';
    if (mode === 'assumed') {
        noteText = ko
            ? '직접 지정한 크기를 이 파일에도 적용했습니다. 두 파일이 같은 단위로 내보내졌다는 가정입니다.'
            : 'The size you set is applied to this file too, which assumes both were exported in the same units.';
    } else if (mode === 'units' && versionGhostInfo.basis !== mainBasis) {
        noteText = ko
            ? '두 파일의 단위 근거가 달라 같은 축척이라는 보장이 없습니다. 크기는 각 파일의 단위(u) 그대로입니다.'
            : 'The two files do not state the same unit, so they are not known to share a scale. Sizes are in each file’s own units.';
    }
    if (noteText) {
        const note = document.createElement('p');
        note.className = 'version-compare-note';
        note.textContent = noteText;
        body.appendChild(note);
    }

    // Inner difference: only where both sides are on one scale. Across a
    // metre-based glTF and a unitless STL the surfaces are not even the same
    // size, so a distance between them would be a made-up number.
    if (versionDeltaComparable()) {
        const devButton = document.createElement('button');
        devButton.type = 'button';
        devButton.className = 'hud-btn outline-btn export-btn version-deviation-btn';
        devButton.id = 'btn-version-deviation';
        devButton.textContent = versionDeviation
            ? (ko ? '차이 색 끄기' : 'Hide difference colours')
            : (ko ? '안쪽 차이 보기' : 'Show inner difference');
        devButton.disabled = versionDeviationRunning;
        devButton.addEventListener('click', toggleVersionDeviation);
        body.appendChild(devButton);

        if (versionDeviation) {
            const r = versionDeviation;
            const lines = document.createElement('div');
            lines.className = 'version-deviation-result';
            const fmt = units => formatVersionSize(units);
            const pct = share => `${(share * 100).toFixed(share > 0 && share < 0.01 ? 2 : 1)}%`;
            const add = (label, oneWay, side) => {
                const line = document.createElement('div');
                line.className = 'version-compare-row' + (oneWay.max > r.tolerance ? ' is-changed' : '');
                const a = document.createElement('span');
                a.textContent = '';
                const b = document.createElement('span');
                b.textContent = label;
                const c = document.createElement('strong');
                c.textContent = oneWay.max > r.tolerance
                    ? (ko ? `최대 ${fmt(oneWay.max)} · ${pct(oneWay.beyondShare)}` : `max ${fmt(oneWay.max)} · ${pct(oneWay.beyondShare)}`)
                    : (ko ? '같음' : 'same');
                line.append(a, b, c);
                if (oneWay.max > r.tolerance && oneWay.maxPoint) {
                    const go = document.createElement('button');
                    go.type = 'button';
                    go.className = 'version-deviation-goto';
                    go.textContent = ko ? '가장 먼 곳 보기 →' : 'Show the furthest point →';
                    go.setAttribute('aria-label', ko
                        ? `${label}: 가장 많이 달라진 곳으로 카메라 이동`
                        : `${label}: move the camera to the largest difference`);
                    go.addEventListener('click', () => focusVersionDeviationPoint(side));
                    line.appendChild(go);
                }
                lines.appendChild(line);
            };
            add(ko ? '주황 쪽에서 달라진 면' : 'Changed in orange', r.v2ToV1, 'v2ToV1');
            add(ko ? '원래 쪽에만 있던 면' : 'Only in the original', r.v1ToV2, 'v1ToV2');
            body.appendChild(lines);
            const method = document.createElement('p');
            method.className = 'version-compare-note';
            method.textContent = ko
                ? `각 꼭짓점에서 상대 파일 표면까지의 최단 거리입니다. 퍼센트는 그 거리가 크기의 0.01%를 넘는 꼭짓점 비율입니다. 빨갈수록 많이 달라진 곳입니다. (${Math.round(r.ms)}ms)`
                : `Shortest distance from each vertex to the other file's surface. The percentage is the share of vertices beyond 0.01% of the size. Redder means further apart. (${Math.round(r.ms)}ms)`;
            body.appendChild(method);
        }
    }
}

function initVersionCompareControls() {
    const pick = document.getElementById('btn-version-compare-pick');
    const input = document.getElementById('version-compare-input');
    const clear = document.getElementById('btn-version-compare-clear');
    if (pick && input) {
        pick.addEventListener('click', () => input.click());
        input.addEventListener('change', async () => {
            const file = input.files && input.files[0];
            input.value = '';
            if (file) await loadVersionGhost(file);
        });
    }
    if (clear) clear.addEventListener('click', () => clearVersionGhost());
    updateVersionCompareUi();
}

// ---------------------------------------------------------------------------
// Inner difference — how far each point of one version is from the other's
// surface. The size table only sees the bounding box, so a hole that moved
// 5mm inside an unchanged outline read "같음" on every axis.
//
// Two things keep the number honest:
//   * distance is to the nearest point on any triangle, not the nearest
//     vertex — a flat face of a box has vertices only at its corners, and a
//     point in its middle is on the surface, not half a face away;
//   * both sides are compared, because a feature removed from v2 leaves no
//     v2 point far from v1 — it only shows as v1 points far from v2.
// A uniform grid over the target's triangles keeps a 200k-triangle print file
// to a few nearby cells per query instead of every triangle.
// ---------------------------------------------------------------------------

let versionDeviation = null; // { v2ToV1: {...}, v1ToV2: {...}, tolerance, ms }
let versionDeviationRunning = false;

function collectRawTriangles(root, frameInverse) {
    const tris = [];
    const m = new THREE.Matrix4();
    const v = new THREE.Vector3();
    root.updateMatrixWorld(true);
    root.traverse(node => {
        if (!node.isMesh || !node.geometry?.attributes?.position) return;
        m.multiplyMatrices(frameInverse, node.matrixWorld);
        const pos = node.geometry.attributes.position;
        const index = node.geometry.index;
        const count = index ? index.count : pos.count;
        for (let i = 0; i + 2 < count; i += 3) {
            for (let k = 0; k < 3; k++) {
                const vi = index ? index.getX(i + k) : i + k;
                v.fromBufferAttribute(pos, vi).applyMatrix4(m);
                tris.push(v.x, v.y, v.z);
            }
        }
    });
    return new Float64Array(tris);
}

function collectRawVertices(root, frameInverse) {
    const out = [];
    const m = new THREE.Matrix4();
    const v = new THREE.Vector3();
    root.updateMatrixWorld(true);
    root.traverse(node => {
        if (!node.isMesh || !node.geometry?.attributes?.position) return;
        m.multiplyMatrices(frameInverse, node.matrixWorld);
        const pos = node.geometry.attributes.position;
        for (let i = 0; i < pos.count; i++) {
            v.fromBufferAttribute(pos, i).applyMatrix4(m);
            out.push(v.x, v.y, v.z);
        }
    });
    return new Float64Array(out);
}

// Closest point on triangle (Ericson, Real-Time Collision Detection 5.1.5),
// returning the squared distance.
function pointTriangleDistanceSq(px, py, pz, t, o) {
    const ax = t[o], ay = t[o + 1], az = t[o + 2];
    const bx = t[o + 3], by = t[o + 4], bz = t[o + 5];
    const cx = t[o + 6], cy = t[o + 7], cz = t[o + 8];
    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    const apx = px - ax, apy = py - ay, apz = pz - az;
    const d1 = abx * apx + aby * apy + abz * apz;
    const d2 = acx * apx + acy * apy + acz * apz;
    let qx, qy, qz;
    if (d1 <= 0 && d2 <= 0) { qx = ax; qy = ay; qz = az; }
    else {
        const bpx = px - bx, bpy = py - by, bpz = pz - bz;
        const d3 = abx * bpx + aby * bpy + abz * bpz;
        const d4 = acx * bpx + acy * bpy + acz * bpz;
        if (d3 >= 0 && d4 <= d3) { qx = bx; qy = by; qz = bz; }
        else {
            const vc = d1 * d4 - d3 * d2;
            if (vc <= 0 && d1 >= 0 && d3 <= 0) {
                const w = d1 / (d1 - d3);
                qx = ax + w * abx; qy = ay + w * aby; qz = az + w * abz;
            } else {
                const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
                const d5 = abx * cpx + aby * cpy + abz * cpz;
                const d6 = acx * cpx + acy * cpy + acz * cpz;
                if (d6 >= 0 && d5 <= d6) { qx = cx; qy = cy; qz = cz; }
                else {
                    const vb = d5 * d2 - d1 * d6;
                    if (vb <= 0 && d2 >= 0 && d6 <= 0) {
                        const w = d2 / (d2 - d6);
                        qx = ax + w * acx; qy = ay + w * acy; qz = az + w * acz;
                    } else {
                        const va = d3 * d6 - d5 * d4;
                        if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
                            const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
                            qx = bx + w * (cx - bx); qy = by + w * (cy - by); qz = bz + w * (cz - bz);
                        } else {
                            const denom = 1 / (va + vb + vc);
                            const vv = vb * denom, ww = vc * denom;
                            qx = ax + abx * vv + acx * ww; qy = ay + aby * vv + acy * ww; qz = az + abz * vv + acz * ww;
                        }
                    }
                }
            }
        }
    }
    const dx = px - qx, dy = py - qy, dz = pz - qz;
    return dx * dx + dy * dy + dz * dz;
}

function buildTriangleGrid(tris) {
    const triCount = tris.length / 9;
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < tris.length; i += 3) {
        const x = tris[i], y = tris[i + 1], z = tris[i + 2];
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    const span = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 1e-9);
    // Aim for a few triangles per occupied cell, capped so the grid stays small.
    const perAxis = Math.max(1, Math.min(96, Math.round(Math.cbrt(triCount) * 1.5)));
    const cell = span / perAxis;
    const nx = Math.max(1, Math.ceil((maxX - minX) / cell) + 1);
    const ny = Math.max(1, Math.ceil((maxY - minY) / cell) + 1);
    const nz = Math.max(1, Math.ceil((maxZ - minZ) / cell) + 1);
    const cells = new Map();
    for (let t = 0; t < triCount; t++) {
        const o = t * 9;
        const x0 = Math.min(tris[o], tris[o + 3], tris[o + 6]), x1 = Math.max(tris[o], tris[o + 3], tris[o + 6]);
        const y0 = Math.min(tris[o + 1], tris[o + 4], tris[o + 7]), y1 = Math.max(tris[o + 1], tris[o + 4], tris[o + 7]);
        const z0 = Math.min(tris[o + 2], tris[o + 5], tris[o + 8]), z1 = Math.max(tris[o + 2], tris[o + 5], tris[o + 8]);
        const ix0 = Math.floor((x0 - minX) / cell), ix1 = Math.floor((x1 - minX) / cell);
        const iy0 = Math.floor((y0 - minY) / cell), iy1 = Math.floor((y1 - minY) / cell);
        const iz0 = Math.floor((z0 - minZ) / cell), iz1 = Math.floor((z1 - minZ) / cell);
        for (let ix = ix0; ix <= ix1; ix++) for (let iy = iy0; iy <= iy1; iy++) for (let iz = iz0; iz <= iz1; iz++) {
            const key = (ix * ny + iy) * nz + iz;
            let list = cells.get(key);
            if (!list) { list = []; cells.set(key, list); }
            list.push(o);
        }
    }
    return { tris, cells, cell, minX, minY, minZ, nx, ny, nz, stamp: new Uint32Array(triCount), mark: 0 };
}

function nearestSurfaceDistance(grid, px, py, pz) {
    const { cells, cell, minX, minY, minZ, nx, ny, nz, tris, stamp } = grid;
    const cx = Math.min(nx - 1, Math.max(0, Math.floor((px - minX) / cell)));
    const cy = Math.min(ny - 1, Math.max(0, Math.floor((py - minY) / cell)));
    const cz = Math.min(nz - 1, Math.max(0, Math.floor((pz - minZ) / cell)));
    grid.mark = (grid.mark + 1) >>> 0;
    if (grid.mark === 0) { stamp.fill(0); grid.mark = 1; }
    const mark = grid.mark;
    let best = Infinity;
    const maxR = Math.max(nx, ny, nz);
    // Distance from the point to the edge of its own cell: anything in ring r
    // is at least (r - 1) * cell + edge away, so stop once best beats that.
    const edge = Math.min(
        px - (minX + cx * cell), minX + (cx + 1) * cell - px,
        py - (minY + cy * cell), minY + (cy + 1) * cell - py,
        pz - (minZ + cz * cell), minZ + (cz + 1) * cell - pz
    );
    for (let r = 0; r <= maxR; r++) {
        if (r > 0) {
            const floor = (r - 1) * cell + Math.max(0, edge);
            if (best <= floor * floor) break;
        }
        for (let ix = cx - r; ix <= cx + r; ix++) {
            if (ix < 0 || ix >= nx) continue;
            for (let iy = cy - r; iy <= cy + r; iy++) {
                if (iy < 0 || iy >= ny) continue;
                for (let iz = cz - r; iz <= cz + r; iz++) {
                    if (iz < 0 || iz >= nz) continue;
                    if (Math.max(Math.abs(ix - cx), Math.abs(iy - cy), Math.abs(iz - cz)) !== r) continue;
                    const list = cells.get((ix * ny + iy) * nz + iz);
                    if (!list) continue;
                    for (let k = 0; k < list.length; k++) {
                        const o = list[k];
                        const tIndex = o / 9;
                        if (stamp[tIndex] === mark) continue;
                        stamp[tIndex] = mark;
                        const d = pointTriangleDistanceSq(px, py, pz, tris, o);
                        if (d < best) best = d;
                    }
                }
            }
        }
    }
    return Math.sqrt(best);
}

// STL writes every corner once per triangle, so the same point appears about
// six times. Measuring each repeat again made a 200k-triangle pair take eight
// seconds of frozen tab; each distinct point is measured once now.
function dedupePoints(points) {
    const n = points.length / 3;
    const map = new Uint32Array(n);
    const seen = new Map();
    const unique = [];
    for (let i = 0; i < n; i++) {
        const x = points[i * 3], y = points[i * 3 + 1], z = points[i * 3 + 2];
        const key = `${x},${y},${z}`;
        let idx = seen.get(key);
        if (idx === undefined) {
            idx = unique.length / 3;
            seen.set(key, idx);
            unique.push(x, y, z);
        }
        map[i] = idx;
    }
    return { unique: new Float64Array(unique), map };
}

// Yield between chunks with a message, not a timer. Chained timers in a tab
// the browser considers backgrounded are held to about one wake-up a second,
// which turned five seconds of work into ninety — 40ms of measuring, then a
// second of waiting. Messages are not throttled that way, and the browser
// still paints between them.
// One waiter per message, in order: a single shared handler would let a second
// caller overwrite the first one's, and the first measurement would never wake.
const versionYieldChannel = typeof MessageChannel !== 'undefined' ? new MessageChannel() : null;
const versionYieldWaiters = [];
if (versionYieldChannel) {
    versionYieldChannel.port1.onmessage = () => {
        const wake = versionYieldWaiters.shift();
        if (wake) wake();
    };
}
function yieldToBrowser() {
    if (!versionYieldChannel) return new Promise(resolve => setTimeout(resolve, 0));
    return new Promise(resolve => {
        versionYieldWaiters.push(resolve);
        versionYieldChannel.port2.postMessage(0);
    });
}

// Chunked so the page keeps painting and can show progress on a large pair.
async function measureOneWay(fromVerts, toTris, tolerance, onProgress) {
    const grid = buildTriangleGrid(toTris);
    const { unique, map } = dedupePoints(fromVerts);
    // Indexing a large mesh takes a moment; let the page paint before measuring.
    await yieldToBrowser();
    const n = unique.length / 3;
    const uniqueDistances = new Float32Array(n);
    let max = 0, beyond = 0, maxIndex = -1;
    const CHUNK_MS = 40;
    let i = 0;
    while (i < n) {
        const sliceStart = performance.now();
        while (i < n && performance.now() - sliceStart < CHUNK_MS) {
            const d = nearestSurfaceDistance(grid, unique[i * 3], unique[i * 3 + 1], unique[i * 3 + 2]);
            uniqueDistances[i] = d;
            if (d > max) { max = d; maxIndex = i; }
            if (d > tolerance) beyond++;
            i++;
        }
        if (onProgress) onProgress(i / n);
        if (i < n) await yieldToBrowser();
    }
    // Per-vertex distances, for colouring the mesh as it is stored.
    const distances = new Float32Array(map.length);
    for (let v = 0; v < map.length; v++) distances[v] = uniqueDistances[map[v]];
    // Where the largest difference is, in the raw file frame, so the bench can
    // take the eye there instead of leaving the user to hunt for the red.
    const maxPoint = maxIndex >= 0
        ? [unique[maxIndex * 3], unique[maxIndex * 3 + 1], unique[maxIndex * 3 + 2]]
        : null;
    return { distances, max, maxPoint, beyondShare: n ? beyond / n : 0, count: n };
}

async function computeVersionDeviation(onProgress) {
    const mainRoot = getVersionMainRoot();
    if (!versionGhost || !mainRoot) return null;
    const started = performance.now();
    // Each file is read in its own root's frame, which is its raw file frame.
    // Reading the ghost through the main root's frame trusted the ghost to
    // have copied this frame's transform already; it copies just before the
    // draw, so a model still easing in after load read a few percent small.
    mainRoot.updateMatrixWorld(true);
    versionGhost.updateMatrixWorld(true);
    const mainInverse = new THREE.Matrix4().copy(mainRoot.matrixWorld).invert();
    const ghostInverse = new THREE.Matrix4().copy(versionGhost.matrixWorld).invert();
    const v1Tris = collectRawTriangles(mainRoot, mainInverse);
    const v2Tris = collectRawTriangles(versionGhost, ghostInverse);
    const v1Verts = collectRawVertices(mainRoot, mainInverse);
    const v2Verts = collectRawVertices(versionGhost, ghostInverse);
    if (!v1Tris.length || !v2Tris.length) return null;
    await yieldToBrowser();
    const size = mainRoot.userData.sourceSize || { x: 1, y: 1, z: 1 };
    const ghostSize = versionGhostInfo?.size || size;
    const extent = Math.max(size.x, size.y, size.z, ghostSize.x, ghostSize.y, ghostSize.z);
    // Same noise floor as the size table: two exports of identical geometry
    // differ by float rounding, not by design.
    const tolerance = extent * 1e-4;
    const v2ToV1 = await measureOneWay(v2Verts, v1Tris, tolerance, f => onProgress && onProgress(f * 0.5));
    const v1ToV2 = await measureOneWay(v1Verts, v2Tris, tolerance, f => onProgress && onProgress(0.5 + f * 0.5));
    return { v2ToV1, v1ToV2, tolerance, ms: performance.now() - started };
}

// Colour the overlay by distance: unchanged stays the dim fill, changed goes
// from amber to red, scaled to the largest difference found.
function applyDeviationColours(result) {
    if (!versionGhost || !result) return;
    const { distances, max } = result.v2ToV1;
    const tol = result.tolerance;
    const unchanged = new THREE.Color(VERSION_GHOST_FILL);
    const low = new THREE.Color(0xffb340);
    const high = new THREE.Color(0xff3b30);
    const c = new THREE.Color();
    let offset = 0;
    versionGhost.traverse(node => {
        if (!node.isMesh || !node.geometry?.attributes?.position) return;
        const count = node.geometry.attributes.position.count;
        const colours = new Float32Array(count * 3);
        for (let i = 0; i < count; i++) {
            const d = distances[offset + i];
            if (d <= tol || max <= tol) c.copy(unchanged);
            else c.copy(low).lerp(high, Math.min(1, (d - tol) / (max - tol)));
            colours[i * 3] = c.r; colours[i * 3 + 1] = c.g; colours[i * 3 + 2] = c.b;
        }
        offset += count;
        node.geometry.setAttribute('color', new THREE.BufferAttribute(colours, 3));
        if (!node.userData.flatGhostMaterial) node.userData.flatGhostMaterial = node.material;
        node.material = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.55, depthWrite: false });
    });
}

function clearDeviationColours() {
    clearVersionDeviationMarker();
    if (!versionGhost) return;
    versionGhost.traverse(node => {
        if (!node.isMesh) return;
        if (node.userData.flatGhostMaterial) {
            node.material.dispose();
            node.material = node.userData.flatGhostMaterial;
            delete node.userData.flatGhostMaterial;
        }
        if (node.geometry?.getAttribute('color')) node.geometry.deleteAttribute('color');
    });
}

function toggleVersionDeviation() {
    if (versionDeviation) {
        clearDeviationColours();
        versionDeviation = null;
        updateVersionCompareUi();
        return;
    }
    if (versionDeviationRunning) return;
    versionDeviationRunning = true;
    const status = document.getElementById('version-compare-status');
    const button = document.getElementById('btn-version-deviation');
    if (button) button.disabled = true;
    const ko = state.language === 'ko';
    const ghostAtStart = versionGhost;
    const show = fraction => {
        if (status) status.textContent = ko ? `계산 중 ${Math.round(fraction * 100)}%` : `MEASURING ${Math.round(fraction * 100)}%`;
    };
    show(0);
    computeVersionDeviation(show).then(result => {
        versionDeviationRunning = false;
        // The overlay may have been closed or replaced while this ran.
        if (!result || versionGhost !== ghostAtStart) { updateVersionCompareUi(); return; }
        versionDeviation = result;
        applyDeviationColours(result);
        addConsoleLog(`[VERSION] Inner difference measured in ${Math.round(result.ms)}ms (${result.v2ToV1.count + result.v1ToV2.count} points).`, 'success');
        updateVersionCompareUi();
    }).catch(err => {
        versionDeviationRunning = false;
        console.error('Version deviation failed', err);
        updateVersionCompareUi();
    });
}

// ---------------------------------------------------------------------------
// Furthest point — the colours say "somewhere red", this takes the eye there.
// A marker of fixed screen size sits on the point (a child of the overlay, so
// it follows the model and is hidden with it for exports), and the camera
// glides to it the same way the front/top views do.
// ---------------------------------------------------------------------------

let versionDeviationMarker = null;
let versionDeviationMarkerTexture = null;

function getDeviationMarkerTexture() {
    if (versionDeviationMarkerTexture) return versionDeviationMarkerTexture;
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size; canvas.height = size;
    const g = canvas.getContext('2d');
    g.strokeStyle = '#ff3b30';
    g.lineWidth = 10;
    g.beginPath(); g.arc(size / 2, size / 2, size / 2 - 10, 0, Math.PI * 2); g.stroke();
    g.fillStyle = '#ffffff';
    g.beginPath(); g.arc(size / 2, size / 2, 9, 0, Math.PI * 2); g.fill();
    versionDeviationMarkerTexture = new THREE.CanvasTexture(canvas);
    return versionDeviationMarkerTexture;
}

function clearVersionDeviationMarker() {
    if (versionDeviationMarker) {
        if (versionDeviationMarker.parent) versionDeviationMarker.parent.remove(versionDeviationMarker);
        versionDeviationMarker.material.dispose();
    }
    versionDeviationMarker = null;
}

function focusVersionDeviationPoint(side) {
    const oneWay = versionDeviation && versionDeviation[side];
    if (!versionGhost || !oneWay || !oneWay.maxPoint || !camera || !controls) return;
    clearVersionDeviationMarker();

    // Both sides were measured in their own root frame, and the overlay root
    // copies the main root's transform, so either point sits in the overlay.
    const marker = new THREE.Sprite(new THREE.SpriteMaterial({
        map: getDeviationMarkerTexture(),
        depthTest: false,
        depthWrite: false,
        transparent: true,
        sizeAttenuation: false
    }));
    marker.name = 'version-deviation-marker';
    marker.renderOrder = 999;
    marker.raycast = () => {}; // not a surface: double-click notes land on the model
    marker.position.set(oneWay.maxPoint[0], oneWay.maxPoint[1], oneWay.maxPoint[2]);
    versionGhost.add(marker);
    versionGhost.updateMatrixWorld(true);
    const worldScale = new THREE.Vector3();
    versionGhost.getWorldScale(worldScale);
    const s = 0.045 / Math.max(worldScale.x, 1e-9);
    marker.scale.set(s, s, 1);
    versionDeviationMarker = marker;

    const world = new THREE.Vector3();
    marker.getWorldPosition(world);

    // Hold the scene still and glide there, keeping the current viewing angle.
    state.cameraMode = 'manual';
    controls.autoRotate = false;
    document.querySelectorAll('.camera-dock-btn[data-view]').forEach(btn => btn.classList.remove('active-dock'));
    const dir = new THREE.Vector3().subVectors(camera.position, controls.target);
    const currentDistance = dir.length() || 1;
    dir.normalize();
    const distance = Math.min(controls.maxDistance || 20, Math.max((controls.minDistance || 0) + 0.2, currentDistance * 0.6));
    targetCameraTarget.copy(world);
    targetCameraPosition.copy(world).addScaledVector(dir, distance);

    const ko = state.language === 'ko';
    const which = side === 'v2ToV1' ? (ko ? '주황 쪽' : 'orange') : (ko ? '원래 쪽' : 'original');
    addConsoleLog(ko
        ? `[VERSION] 가장 많이 달라진 곳(${which}): ${formatVersionSize(oneWay.max)}`
        : `[VERSION] Largest difference (${which}): ${formatVersionSize(oneWay.max)}`, 'info');
}
