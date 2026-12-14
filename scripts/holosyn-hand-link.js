// ---------------------------------------------------------------------------
// Hand Link — move the hologram with bare hands in front of the webcam.
//
//   one hand pinched (thumb to index) and moved  → turn it (and tilt the view)
//   let go while moving                          → it keeps spinning, slowing
//   both hands pinched, pulled apart / together  → explode / reassemble
//
// Hands are found by MediaPipe's hand landmarker, bundled in vendor/ like the
// rest so it works offline; it is only fetched (≈23 MB) the first time the
// link is switched on. Frames from the camera stay in the browser: nothing is
// recorded or sent.
//
// A pinch is judged against the size of the hand (wrist to the base of the
// middle finger), so it reads the same near and far from the camera, and it
// has two thresholds — closing tighter than opening — so it does not flicker.
// ---------------------------------------------------------------------------

const HAND_LINK_ROOT = (() => {
    const src = document.currentScript && document.currentScript.src;
    return src ? new URL('../vendor/mediapipe/', src).href : 'vendor/mediapipe/';
})();
const HAND_PINCH_ON = 0.32;   // thumb–index gap / hand size, to start a pinch
const HAND_PINCH_OFF = 0.48;  // … and to let go
const HAND_TURN = Math.PI * 2.2;      // radians for a pinch dragged across the whole frame
const HAND_TILT = Math.PI * 0.9;
const HAND_SPREAD = 1.6;              // explode level per frame-width of spread
const HAND_SPIN_DECAY = 1.4;          // per second
const HAND_BONES = [
    [0, 1], [1, 2], [2, 3], [3, 4],
    [0, 5], [5, 6], [6, 7], [7, 8],
    [5, 9], [9, 10], [10, 11], [11, 12],
    [9, 13], [13, 14], [14, 15], [15, 16],
    [13, 17], [0, 17], [17, 18], [18, 19], [19, 20]
];

const handLink = {
    active: false,
    loading: false,
    landmarker: null,
    stream: null,
    video: null,
    canvas: null,
    raf: 0,
    lastVideoTime: -1,
    lastFrame: 0,
    hands: [],        // smoothed: { points: [{x,y}], pinching, pinch: {x,y}, ratio, seen }
    grab: null,       // one-hand turn in progress
    spread: null,     // two-hand explode in progress
    spin: 0,          // radians per second left over from a flick
    yawVelocity: 0,
    heldSpeed: null,  // auto-rotation paused while a hand holds the model
    color: '#00e5ff'
};

async function loadHandLandmarker() {
    const vision = await import(`${HAND_LINK_ROOT}vision_bundle.js`);
    const fileset = await vision.FilesetResolver.forVisionTasks(`${HAND_LINK_ROOT}wasm`);
    const make = delegate => vision.HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: `${HAND_LINK_ROOT}models/hand_landmarker.task`, delegate },
        runningMode: 'VIDEO',
        numHands: 2,
        minHandDetectionConfidence: 0.6,
        minHandPresenceConfidence: 0.6,
        minTrackingConfidence: 0.5
    });
    try {
        return await make('GPU');
    } catch (e) {
        return make('CPU');
    }
}

function ensureHandLinkLayers() {
    const vp = document.getElementById('hologram-viewport');
    const host = vp && vp.parentElement;
    if (!host) return false;
    if (!handLink.canvas) {
        const canvas = document.createElement('canvas');
        canvas.id = 'hand-link-hud';
        canvas.className = 'hand-link-hud';
        canvas.setAttribute('aria-hidden', 'true');
        host.appendChild(canvas);
        handLink.canvas = canvas;
    }
    if (!handLink.video) {
        const video = document.createElement('video');
        video.id = 'hand-link-cam';
        video.className = 'hand-link-cam';
        video.muted = true;
        video.playsInline = true;
        video.setAttribute('aria-label', 'Hand Link camera');
        host.appendChild(video);
        handLink.video = video;
    }
    return true;
}

async function setHandLinkActive(on) {
    if (on === handLink.active || handLink.loading) return;
    const ko = state.language === 'ko';
    if (!on) {
        stopHandLink();
        return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        addConsoleLog(ko ? '[손 조작] 이 브라우저는 카메라를 쓸 수 없습니다.' : '[HAND] This browser cannot use a camera.', 'warning');
        return;
    }
    if (!ensureHandLinkLayers()) return;
    handLink.loading = true;
    updateHandLinkButton();
    updateGesturePilotPanel(ko ? 'HAND LINK 준비 중' : 'HAND LINK LOADING', 0, true);
    try {
        const [landmarker, stream] = await Promise.all([
            handLink.landmarker ? Promise.resolve(handLink.landmarker) : loadHandLandmarker(),
            navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' }, audio: false })
        ]);
        handLink.landmarker = landmarker;
        handLink.stream = stream;
        handLink.video.srcObject = stream;
        await handLink.video.play();
    } catch (err) {
        handLink.loading = false;
        if (handLink.stream) handLink.stream.getTracks().forEach(t => t.stop());
        handLink.stream = null;
        updateHandLinkButton();
        const denied = err && (err.name === 'NotAllowedError' || err.name === 'SecurityError');
        const missing = err && (err.name === 'NotFoundError' || err.name === 'OverconstrainedError');
        addConsoleLog(denied
            ? (ko ? '[손 조작] 카메라 사용이 허용되지 않았습니다. 주소창의 카메라 권한을 켜 주세요.' : '[HAND] Camera access was not allowed. Turn it on from the address bar.')
            : missing
                ? (ko ? '[손 조작] 연결된 카메라를 찾지 못했습니다.' : '[HAND] No camera found.')
                : (ko ? `[손 조작] 손 인식을 시작하지 못했습니다: ${err && err.message ? err.message : err}` : `[HAND] Could not start hand tracking: ${err && err.message ? err.message : err}`),
        'warning');
        updateGesturePilotPanel(ko ? 'HAND LINK 꺼짐' : 'HAND LINK OFF', 0, true);
        return;
    }
    handLink.loading = false;
    handLink.active = true;
    handLink.lastVideoTime = -1;
    handLink.lastFrame = performance.now();
    handLink.hands = [];
    handLink.grab = handLink.spread = null;
    const themed = getComputedStyle(document.documentElement).getPropertyValue('--theme-color').trim();
    handLink.color = themed || '#00e5ff';
    document.body.classList.add('hand-link-on');
    updateHandLinkButton();
    if (typeof playSynthSweep === 'function') playSynthSweep(260, 880, 0.35);
    addConsoleLog(ko
        ? '[손 조작] 연결됨 — 엄지와 검지로 집어 돌리고, 두 손으로 집어 벌리면 분해됩니다. 화면은 이 브라우저 안에서만 쓰고 저장·전송하지 않습니다.'
        : '[HAND] Linked — pinch thumb and index to turn it, pinch with both hands and pull apart to explode. Frames stay in this browser; nothing is saved or sent.', 'info');
    updateGesturePilotPanel('HAND LINK', 0, true);
    handLink.raf = requestAnimationFrame(handLinkLoop);
}

function stopHandLink() {
    handLink.active = false;
    cancelAnimationFrame(handLink.raf);
    if (handLink.stream) handLink.stream.getTracks().forEach(t => t.stop());
    handLink.stream = null;
    if (handLink.video) handLink.video.srcObject = null;
    handLink.hands = [];
    holdAutoRotation(false);
    handLink.grab = handLink.spread = null;
    handLink.spin = 0;
    if (handLink.canvas) {
        const ctx = handLink.canvas.getContext('2d');
        ctx.clearRect(0, 0, handLink.canvas.width, handLink.canvas.height);
    }
    document.body.classList.remove('hand-link-on');
    updateHandLinkButton();
}

function updateHandLinkButton() {
    const btn = document.getElementById('btn-hand-link');
    if (!btn) return;
    const ko = state.language === 'ko';
    btn.setAttribute('aria-pressed', String(handLink.active));
    btn.classList.toggle('active', handLink.active);
    btn.classList.toggle('loading', handLink.loading);
    btn.title = handLink.loading
        ? (ko ? '손 인식 준비 중…' : 'Starting hand tracking…')
        : handLink.active
            ? (ko ? '손 조작 끄기 (카메라 끄기)' : 'Turn off Hand Link (camera off)')
            : (ko ? '손 조작 — 카메라 앞에서 맨손으로 돌리고 분해하기' : 'Hand Link — turn and explode it with bare hands in front of the camera');
}

function handLinkLoop(now) {
    if (!handLink.active) return;
    handLink.raf = requestAnimationFrame(handLinkLoop);
    const dt = Math.min(0.1, Math.max(0, (now - handLink.lastFrame) / 1000));
    handLink.lastFrame = now;
    const v = handLink.video;
    if (v && v.readyState >= 2 && v.currentTime !== handLink.lastVideoTime) {
        handLink.lastVideoTime = v.currentTime;
        let result = null;
        try {
            result = handLink.landmarker.detectForVideo(v, now);
        } catch (e) { /* a dropped frame */ }
        if (result) processHandResult(result, dt);
    } else {
        applyHandSpin(dt);
    }
    drawHandLinkHud();
}

// Landmarks come normalised to the camera image; mirrored here so moving the
// hand right moves things right, as in a mirror.
function processHandResult(result, dt) {
    const raw = (result.landmarks || []).map(lm => lm.map(p => ({ x: 1 - p.x, y: p.y })));
    const next = raw.map(points => {
        // Follow the hand nearest to where one was last frame, to smooth it.
        let prev = null, best = Infinity;
        handLink.hands.forEach(h => {
            const d = Math.hypot(h.points[0].x - points[0].x, h.points[0].y - points[0].y);
            if (d < best && d < 0.2) { best = d; prev = h; }
        });
        const smoothed = prev ? points.map((p, i) => ({
            x: prev.points[i].x + (p.x - prev.points[i].x) * 0.55,
            y: prev.points[i].y + (p.y - prev.points[i].y) * 0.55
        })) : points;
        const size = Math.hypot(smoothed[9].x - smoothed[0].x, smoothed[9].y - smoothed[0].y) || 1e-3;
        const ratio = Math.hypot(smoothed[4].x - smoothed[8].x, smoothed[4].y - smoothed[8].y) / size;
        const wasPinching = prev ? prev.pinching : false;
        const pinching = wasPinching ? ratio < HAND_PINCH_OFF : ratio < HAND_PINCH_ON;
        return {
            points: smoothed,
            ratio,
            pinching,
            pinch: { x: (smoothed[4].x + smoothed[8].x) / 2, y: (smoothed[4].y + smoothed[8].y) / 2 }
        };
    });
    handLink.hands = next;
    applyHandGestures(dt);
}

function applyHandGestures(dt) {
    const ko = state.language === 'ko';
    const pinched = handLink.hands.filter(h => h.pinching);
    const usable = typeof shouldUseGesturePilot === 'function' && shouldUseGesturePilot();
    const model = activeModelGroup;

    if (!usable || !model) {
        holdAutoRotation(false);
        handLink.grab = handLink.spread = null;
        applyHandSpin(dt);
        return;
    }

    if (pinched.length >= 2) {
        // Both hands: pull apart to explode, push together to reassemble.
        const [a, b] = pinched;
        const d = Math.hypot(a.pinch.x - b.pinch.x, a.pinch.y - b.pinch.y);
        if (!handLink.spread) {
            handLink.spread = { d0: d, level0: state.explodedLevel };
            handLink.grab = null;
            holdAutoRotation(false);
            if (typeof playSynthClick === 'function') playSynthClick(520, 0.06);
        }
        setGestureExplodedLevel(handLink.spread.level0 + (d - handLink.spread.d0) * HAND_SPREAD);
        updateGesturePilotPanel(ko ? '두 손 분해' : 'HAND SPREAD', state.explodedLevel, true);
        handLink.spin = 0;
        return;
    }
    handLink.spread = null;

    if (pinched.length === 1) {
        const h = pinched[0];
        if (!handLink.grab) {
            holdAutoRotation(true);
            const offset = camera.position.clone().sub(controls.target);
            const spherical = new THREE.Spherical().setFromVector3(offset);
            handLink.grab = { x0: h.pinch.x, y0: h.pinch.y, yaw0: model.rotation.y, phi0: spherical.phi, lastYaw: model.rotation.y };
            handLink.spin = 0;
            handLink.yawVelocity = 0;
            if (typeof playSynthClick === 'function') playSynthClick(760, 0.05);
        }
        const g = handLink.grab;
        const yaw = g.yaw0 + (h.pinch.x - g.x0) * HAND_TURN;
        model.rotation.y = yaw;
        if (dt > 0) {
            const v = (yaw - g.lastYaw) / dt;
            handLink.yawVelocity += (v - handLink.yawVelocity) * 0.35;
        }
        g.lastYaw = yaw;
        if (state.cameraMode === 'orbit') {
            // Raise the hand to look from above, lower it to look from below.
            const offset = camera.position.clone().sub(controls.target);
            const spherical = new THREE.Spherical().setFromVector3(offset);
            spherical.phi = clampValue(g.phi0 + (h.pinch.y - g.y0) * HAND_TILT, 0.15, Math.PI - 0.15);
            camera.position.copy(controls.target).add(new THREE.Vector3().setFromSpherical(spherical));
            camera.lookAt(controls.target);
        }
        updateGesturePilotPanel(ko ? '손으로 돌리는 중' : 'HAND GRAB', Math.min(1, Math.abs(handLink.yawVelocity) / 6), true);
        return;
    }

    if (handLink.grab) {
        holdAutoRotation(false);
        // Let go: a quick hand leaves it spinning, a still one leaves it put.
        const v = handLink.yawVelocity;
        handLink.spin = Math.abs(v) > 0.8 ? clampValue(v, -12, 12) : 0;
        handLink.grab = null;
        if (handLink.spin) updateGesturePilotPanel(ko ? '튕겨 돌림' : 'HAND FLICK', Math.min(1, Math.abs(handLink.spin) / 12), true);
    }
    applyHandSpin(dt);
}

// The bench keeps the model turning on its own; a held model must stay where
// the hand puts it, so that pauses until the hand lets go.
function holdAutoRotation(hold) {
    if (hold && handLink.heldSpeed === null) {
        handLink.heldSpeed = state.rotationSpeed;
        state.rotationSpeed = 0;
    } else if (!hold && handLink.heldSpeed !== null) {
        state.rotationSpeed = handLink.heldSpeed;
        handLink.heldSpeed = null;
    }
}

function applyHandSpin(dt) {
    if (!handLink.spin || !activeModelGroup) return;
    activeModelGroup.rotation.y += handLink.spin * dt;
    handLink.spin *= Math.exp(-HAND_SPIN_DECAY * dt);
    if (Math.abs(handLink.spin) < 0.05) handLink.spin = 0;
}

function drawHandLinkHud() {
    const canvas = handLink.canvas;
    if (!canvas) return;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const color = handLink.color;
    // The camera frame laid over the viewport like a cover image, keeping its
    // proportions, so a hand is drawn the shape it is.
    const v = handLink.video;
    const aspect = v && v.videoWidth && v.videoHeight ? v.videoWidth / v.videoHeight : 4 / 3;
    let dw = w, dh = w / aspect;
    if (dh < h) { dh = h; dw = h * aspect; }
    const ox = (w - dw) / 2, oy = (h - dh) / 2;
    const X = p => ox + p.x * dw, Y = p => oy + p.y * dh;
    ctx.lineCap = 'round';
    ctx.shadowColor = color;

    handLink.hands.forEach(hand => {
        const pts = hand.points;
        ctx.globalAlpha = 0.55;
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.shadowBlur = 10;
        ctx.beginPath();
        HAND_BONES.forEach(([a, b]) => {
            ctx.moveTo(X(pts[a]), Y(pts[a]));
            ctx.lineTo(X(pts[b]), Y(pts[b]));
        });
        ctx.stroke();
        ctx.globalAlpha = 0.9;
        ctx.fillStyle = color;
        pts.forEach((p, i) => {
            const tip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
            ctx.beginPath();
            ctx.arc(X(p), Y(p), tip ? 4 : 2.5, 0, Math.PI * 2);
            ctx.fill();
        });

        // Pinch reticle: the ring closes as thumb and index come together.
        const cx = X(hand.pinch), cy = Y(hand.pinch);
        const closeness = clampValue((HAND_PINCH_OFF + 0.25 - hand.ratio) / (HAND_PINCH_OFF + 0.25 - HAND_PINCH_ON), 0, 1);
        ctx.shadowBlur = hand.pinching ? 18 : 8;
        ctx.globalAlpha = hand.pinching ? 1 : 0.7;
        ctx.lineWidth = hand.pinching ? 3 : 1.5;
        ctx.beginPath();
        ctx.arc(cx, cy, 20, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (hand.pinching ? 1 : closeness));
        ctx.stroke();
        ctx.lineWidth = 1.5;
        [[0, -1], [1, 0], [0, 1], [-1, 0]].forEach(([dx, dy]) => {
            ctx.beginPath();
            ctx.moveTo(cx + dx * 26, cy + dy * 26);
            ctx.lineTo(cx + dx * 32, cy + dy * 32);
            ctx.stroke();
        });
        if (hand.pinching) {
            ctx.globalAlpha = 0.25;
            ctx.beginPath();
            ctx.arc(cx, cy, 14, 0, Math.PI * 2);
            ctx.fill();
        }
    });

    const pinched = handLink.hands.filter(hd => hd.pinching);
    if (pinched.length >= 2 && handLink.spread) {
        const [a, b] = pinched;
        ctx.globalAlpha = 0.85;
        ctx.lineWidth = 1.5;
        ctx.shadowBlur = 12;
        ctx.setLineDash([6, 6]);
        ctx.beginPath();
        ctx.moveTo(X(a.pinch), Y(a.pinch));
        ctx.lineTo(X(b.pinch), Y(b.pinch));
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = '600 12px "Share Tech Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText(`EXPLODE ${Math.round(state.explodedLevel * 100)}%`, (X(a.pinch) + X(b.pinch)) / 2, (Y(a.pinch) + Y(b.pinch)) / 2 - 12);
    } else if (pinched.length === 1) {
        ctx.globalAlpha = 0.85;
        ctx.shadowBlur = 8;
        ctx.font = '600 11px "Share Tech Mono", monospace';
        ctx.textAlign = 'left';
        ctx.fillText('GRAB', X(pinched[0].pinch) + 36, Y(pinched[0].pinch) + 4);
    }
    ctx.globalAlpha = 1;
    ctx.shadowBlur = 0;
}

function initHandLinkControls() {
    const btn = document.getElementById('btn-hand-link');
    if (!btn || btn.dataset.handLinkBound === 'true') return;
    btn.dataset.handLinkBound = 'true';
    btn.addEventListener('click', () => setHandLinkActive(!handLink.active));
    updateHandLinkButton();
    // The camera goes off with the tab, not just the button.
    window.addEventListener('pagehide', () => { if (handLink.active) stopHandLink(); });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initHandLinkControls);
else initHandLinkControls();
