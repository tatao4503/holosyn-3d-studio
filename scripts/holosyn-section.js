// HOLOSYN — section view
//
// A print file hides what matters most before printing: wall thickness, a
// hollow that should be solid, a boss that does not reach the floor. Cut the
// model along one of its own axes and look inside.
//
// Three choices keep it honest and out of the way:
//   * the cut lives in the model's own frame, so it turns with the model in
//     orbit instead of sweeping across it, and the slider reads in the same
//     units the caliper uses (mm for glTF, mm* for a user-set scale, else u);
//   * the cut faces are filled by drawing the model's back faces in one flat
//     colour, clipped by the same plane — wherever the eye looks into solid
//     material it sees the fill, wherever it looks into a hollow it sees the
//     far wall. No mesh surgery, works on any triangle soup;
//   * the fill meshes live outside the model group, so exports, Part Scan,
//     measurements and the version overlay never see them.
//
// Classic script, shared global scope.

const SECTION_FILL_COLOR = 0xd2344a;

const sectionState = { active: false, axis: 'y', fraction: 0.5, flip: false };
const sectionPlane = new THREE.Plane();
const sectionPlanes = [sectionPlane];
const sectionClippedMaterials = new Set();
const sectionCaps = new Map(); // source mesh -> fill mesh
let sectionCapGroup = null;
let sectionCapMaterial = null;
let sectionBounds = null; // { root, min: Vector3, max: Vector3 }

function getSectionRoot() {
    if (!activeModelGroup) return null;
    const ghost = typeof versionGhost !== 'undefined' ? versionGhost : null;
    return activeModelGroup.children.find(child => child !== ghost) || null;
}

function computeSectionBounds(root) {
    root.updateMatrixWorld(true);
    const inverse = new THREE.Matrix4().copy(root.matrixWorld).invert();
    const box = new THREE.Box3();
    const part = new THREE.Box3();
    const m = new THREE.Matrix4();
    root.traverse(node => {
        if (!node.isMesh || !node.geometry) return;
        if (!node.geometry.boundingBox) node.geometry.computeBoundingBox();
        if (!node.geometry.boundingBox) return;
        m.multiplyMatrices(inverse, node.matrixWorld);
        part.copy(node.geometry.boundingBox).applyMatrix4(m);
        box.union(part);
    });
    if (box.isEmpty()) return null;
    return { root, min: box.min.clone(), max: box.max.clone() };
}

const SECTION_AXIS_INDEX = { x: 0, y: 1, z: 2 };

// Position of the cut along the chosen axis, in the model's own units.
function sectionCutPosition() {
    if (!sectionBounds) return 0;
    const i = SECTION_AXIS_INDEX[sectionState.axis];
    const lo = sectionBounds.min.getComponent(i);
    const hi = sectionBounds.max.getComponent(i);
    return lo + (hi - lo) * sectionState.fraction;
}

function sectionSpan() {
    if (!sectionBounds) return 0;
    const i = SECTION_AXIS_INDEX[sectionState.axis];
    return sectionBounds.max.getComponent(i) - sectionBounds.min.getComponent(i);
}

// Keeps the part where (x - cut) * side <= 0: the lower / left / back part by
// default, the other side when flipped.
function updateSectionPlane() {
    const root = sectionBounds && sectionBounds.root;
    if (!root) return;
    const side = sectionState.flip ? -1 : 1;
    const normal = new THREE.Vector3();
    normal.setComponent(SECTION_AXIS_INDEX[sectionState.axis], -side);
    sectionPlane.set(normal, side * sectionCutPosition());
    root.updateMatrixWorld(true);
    sectionPlane.applyMatrix4(root.matrixWorld);
}

// True when a world point lies in the part the cut has removed, so clicks
// and the caliper do not land on geometry that is no longer drawn.
function sectionHidesPoint(point) {
    return sectionState.active && sectionBounds && sectionPlane.distanceToPoint(point) < 0;
}

function forEachMaterial(node, fn) {
    const mat = node.material;
    if (!mat) return;
    if (Array.isArray(mat)) mat.forEach(fn); else fn(mat);
}

function clipMaterial(mat) {
    if (mat.clippingPlanes === sectionPlanes) return;
    mat.clippingPlanes = sectionPlanes;
    mat.needsUpdate = true;
    sectionClippedMaterials.add(mat);
}

function ensureSectionCapGroup() {
    if (!sectionCapGroup) {
        sectionCapGroup = new THREE.Group();
        sectionCapGroup.name = 'section-fill';
    }
    if (sectionCapGroup.parent !== scene) scene.add(sectionCapGroup);
    if (!sectionCapMaterial) {
        sectionCapMaterial = new THREE.MeshBasicMaterial({
            color: SECTION_FILL_COLOR,
            side: THREE.BackSide,
            clippingPlanes: sectionPlanes
        });
    }
}

function isNodeShown(node, stopAt) {
    for (let n = node; n && n !== stopAt; n = n.parent) {
        if (!n.visible) return false;
    }
    return true;
}

// Every frame while the section is on, just before drawing: follow the model
// (it turns in orbit, parts move in the exploded view), clip whatever
// materials the render modes have swapped in since, and keep one fill mesh
// per visible model mesh.
function syncSectionView() {
    if (!sectionState.active || !scene) return;
    // Set here, not only when switched on: the renderer may not exist yet at
    // that moment, and clipping planes do nothing without this flag.
    if (renderer && !renderer.localClippingEnabled) renderer.localClippingEnabled = true;
    const root = getSectionRoot();
    if (!root) return;
    if (!sectionBounds || sectionBounds.root !== root) {
        sectionBounds = computeSectionBounds(root);
        updateSectionUi();
        if (!sectionBounds) return;
    }
    updateSectionPlane();

    activeModelGroup.traverse(node => {
        if (node.isMesh || node.isLine || node.isPoints) forEachMaterial(node, clipMaterial);
    });

    ensureSectionCapGroup();
    const seen = new Set();
    root.traverse(node => {
        if (!node.isMesh || !node.geometry || node.isSkinnedMesh) return;
        seen.add(node);
        let cap = sectionCaps.get(node);
        if (!cap || cap.geometry !== node.geometry) {
            if (cap) sectionCapGroup.remove(cap);
            cap = new THREE.Mesh(node.geometry, sectionCapMaterial);
            cap.matrixAutoUpdate = false;
            cap.raycast = () => {};
            sectionCaps.set(node, cap);
            sectionCapGroup.add(cap);
        }
        cap.matrix.copy(node.matrixWorld);
        cap.matrixWorldNeedsUpdate = true;
        cap.visible = isNodeShown(node, activeModelGroup.parent);
    });
    sectionCaps.forEach((cap, source) => {
        if (seen.has(source)) return;
        sectionCapGroup.remove(cap);
        sectionCaps.delete(source);
    });
}

function clearSectionView() {
    sectionClippedMaterials.forEach(mat => {
        if (mat.clippingPlanes === sectionPlanes) {
            mat.clippingPlanes = null;
            mat.needsUpdate = true;
        }
    });
    sectionClippedMaterials.clear();
    sectionCaps.forEach(cap => { if (cap.parent) cap.parent.remove(cap); });
    sectionCaps.clear();
    if (sectionCapGroup && sectionCapGroup.parent) sectionCapGroup.parent.remove(sectionCapGroup);
    sectionBounds = null;
}

function setSectionActive(on) {
    if (on === sectionState.active) return;
    sectionState.active = on;
    if (on) {
        if (renderer) renderer.localClippingEnabled = true;
        const root = getSectionRoot();
        sectionBounds = root ? computeSectionBounds(root) : null;
        syncSectionView();
    } else {
        clearSectionView();
    }
    updateSectionUi();
    addConsoleLog(on
        ? (state.language === 'ko' ? '[SECTION] 단면 보기를 켰습니다.' : '[SECTION] Section view on.')
        : (state.language === 'ko' ? '[SECTION] 단면 보기를 껐습니다.' : '[SECTION] Section view off.'), 'info');
}

function setSectionAxis(axis) {
    if (!(axis in SECTION_AXIS_INDEX)) return;
    sectionState.axis = axis;
    if (!sectionState.active) setSectionActive(true);
    else updateSectionUi();
}

function updateSectionUi() {
    const ko = state.language === 'ko';
    const status = document.getElementById('section-status');
    const toggle = document.getElementById('btn-section-toggle');
    const range = document.getElementById('section-range');
    const readout = document.getElementById('section-readout');
    const flip = document.getElementById('btn-section-flip');
    if (status) status.textContent = sectionState.active ? (ko ? '자르는 중' : 'CUTTING') : (ko ? '꺼짐' : 'OFF');
    if (toggle) {
        const label = toggle.querySelector('span');
        if (label) label.textContent = sectionState.active ? (ko ? '단면 끄기' : 'Turn off') : (ko ? '단면 보기' : 'Section view');
        toggle.setAttribute('aria-pressed', String(sectionState.active));
    }
    document.querySelectorAll('.section-axis-btn').forEach(btn => {
        const on = btn.getAttribute('data-axis') === sectionState.axis;
        btn.classList.toggle('active', on);
        btn.setAttribute('aria-pressed', String(on));
    });
    if (range) {
        range.value = String(Math.round(sectionState.fraction * 1000));
        range.disabled = !sectionState.active;
    }
    if (flip) {
        flip.disabled = !sectionState.active;
        flip.setAttribute('aria-pressed', String(sectionState.flip));
    }
    if (readout) {
        if (!sectionState.active) {
            readout.textContent = ko
                ? '축을 고르면 그 방향으로 모델을 자릅니다. 잘린 면은 붉게 채워져 벽 두께가 보입니다.'
                : 'Pick an axis to cut the model along it. Cut faces fill in red so wall thickness shows.';
        } else if (!sectionBounds) {
            readout.textContent = ko ? '자를 모델이 없습니다.' : 'No model to cut.';
        } else {
            const axis = sectionState.axis.toUpperCase();
            const from = sectionCutPosition() - sectionBounds.min.getComponent(SECTION_AXIS_INDEX[sectionState.axis]);
            // Named by the file's own axis direction, which is what the maker
            // set up in CAD; "front" and "top" depend on how it was exported.
            const sign = sectionState.flip ? '+' : '−';
            const keep = ko ? `${sign}${axis} 쪽을 남김` : `keeping ${sign}${axis}`;
            readout.textContent = ko
                ? `${axis} 축, 한쪽 끝에서 ${formatMeasurementDistance(from)} / 전체 ${formatMeasurementDistance(sectionSpan())} · ${keep}`
                : `${axis} axis, ${formatMeasurementDistance(from)} from one end of ${formatMeasurementDistance(sectionSpan())} · ${keep}`;
        }
        if (range) range.setAttribute('aria-valuetext', readout.textContent);
    }
}

function initSectionControls() {
    const toggle = document.getElementById('btn-section-toggle');
    const range = document.getElementById('section-range');
    const flip = document.getElementById('btn-section-flip');
    if (toggle) toggle.addEventListener('click', () => setSectionActive(!sectionState.active));
    document.querySelectorAll('.section-axis-btn').forEach(btn => {
        btn.addEventListener('click', () => setSectionAxis(btn.getAttribute('data-axis')));
    });
    if (range) {
        range.addEventListener('input', () => {
            sectionState.fraction = Math.min(1, Math.max(0, Number(range.value) / 1000));
            updateSectionUi();
        });
    }
    if (flip) {
        flip.addEventListener('click', () => {
            sectionState.flip = !sectionState.flip;
            updateSectionUi();
        });
    }
    updateSectionUi();
}
