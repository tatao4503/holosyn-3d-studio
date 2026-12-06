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
