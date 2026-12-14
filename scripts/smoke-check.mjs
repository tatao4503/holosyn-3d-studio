#!/usr/bin/env node
import { access, readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

// `--root <dir>` verifies a built deploy bundle (e.g. _site) instead of the repo.
// The bundle has no docs or launchers, so it only checks that every local asset
// index.html asks for actually shipped.
const rootFlagIndex = process.argv.indexOf('--root');
const bundleRoot = rootFlagIndex !== -1 ? process.argv[rootFlagIndex + 1] : null;

// Every non-remote src/href in index.html must exist, or the deploy boots dead.
function collectLocalAssetRefs(html) {
  const refs = new Set();
  const pattern = /(?:src|href)="([^"]+)"/g;
  let match;
  while ((match = pattern.exec(html)) !== null) {
    const raw = match[1].trim();
    if (!raw) continue;
    if (/^(https?:)?\/\//i.test(raw)) continue;
    if (/^(data:|mailto:|#|javascript:)/i.test(raw)) continue;
    refs.add(raw.split(/[?#]/)[0]);
  }
  return [...refs];
}

async function assertLocalAssetsExist(html, root = '.') {
  const missing = [];
  for (const ref of collectLocalAssetRefs(html)) {
    try {
      await access(join(root, ref));
    } catch {
      missing.push(ref);
    }
  }
  assert(
    missing.length === 0,
    `index.html references missing local asset(s): ${missing.join(', ')}`
  );
}

async function verifyDeployBundle(root) {
  const html = await readFile(join(root, 'index.html'), 'utf8');
  for (const file of ['index.css', 'app.js', 'scripts/holosyn-timeline.js', 'scripts/holosyn-pro-managers.js']) {
    await access(join(root, file));
  }
  await assertLocalAssetsExist(html, root);
  console.log(`HOLOSYN deploy bundle check passed (${root}).`);
}

const requiredFiles = [
  'bench/index.html',
  'stage/index.html',
  'scripts/holosyn-audio.js',
  'scripts/holosyn-voice.js',
  'scripts/holosyn-pyramid.js',
  'scripts/holosyn-stl-parser.js',
  'scripts/holosyn-sample-models.js',
  'scripts/holosyn-version-compare.js',
  'scripts/holosyn-section.js',
  'scripts/holosyn-print-check.js',
  'scripts/holosyn-wall-thickness.js',
  'scripts/holosyn-islands.js',
  'scripts/holosyn-hand-link.js',
  'vendor/mediapipe/vision_bundle.js',
  'vendor/mediapipe/wasm/vision_wasm_internal.js',
  'vendor/mediapipe/wasm/vision_wasm_internal.wasm',
  'vendor/mediapipe/models/hand_landmarker.task',
  'scripts/holosyn-portable-project.js',
  'scripts/holosyn-archive.js',
  'scripts/holosyn-share-links.js',
  'scripts/holosyn-presenter-records.js',
  'scripts/holosyn-media-exports.js',
  'scripts/holosyn-handoff-docs.js',
  'scripts/holosyn-beta-ops.js',
  'scripts/holosyn-stage-tools.js',
  'scripts/holosyn-stage-only.js',
  'index.html',
  'index.css',
  'app.js',
  'scripts/holosyn-timeline.js',
  'scripts/holosyn-pro-managers.js',
  'README.md',
  'USER_GUIDE.md',
  'DEMO_SCRIPT.md',
  'HOLOSYN 실행.command',
  'HOLOSYN 발표.command',
  'HOLOSYN 전시.command',
];

const requiredAssetFiles = [
  'vendor/fonts/fonts.css',
  'vendor/fonts/inter-300.ttf',
  'vendor/fonts/inter-400.ttf',
  'vendor/fonts/inter-500.ttf',
  'vendor/fonts/inter-600.ttf',
  'vendor/fonts/inter-700.ttf',
  'vendor/fonts/outfit-300.ttf',
  'vendor/fonts/outfit-400.ttf',
  'vendor/fonts/outfit-500.ttf',
  'vendor/fonts/outfit-600.ttf',
  'vendor/fonts/outfit-700.ttf',
  'vendor/fonts/outfit-900.ttf',
  'vendor/fonts/share-tech-mono-400.ttf',
  'vendor/lucide/lucide.min.js',
  'vendor/peerjs/peerjs.min.js',
  'vendor/qrcode/qrcode.js',
  'vendor/three/three.min.js',
  'vendor/three/OrbitControls.js',
  'vendor/three/GLTFExporter.js',
  'vendor/three/GLTFLoader.js',
  'vendor/three/OBJLoader.js',
  'vendor/three/EffectComposer.js',
  'vendor/three/RenderPass.js',
  'vendor/three/ShaderPass.js',
  'vendor/three/CopyShader.js',
  'vendor/three/LuminosityHighPassShader.js',
  'vendor/three/UnrealBloomPass.js',
  'vendor/three/BokehShader.js',
  'vendor/three/BokehPass.js',
];

const htmlSelectors = [
  'btn-thin-wall-toggle',
  'thin-wall-min',
  'print-bed-w',
  'print-bed-d',
  'print-bed-h',
  'btn-overhang-save-stl',
  'btn-overhang-toggle',
  'overhang-angle',
  'print-check-panel',
  'btn-print-check',
  'section-panel',
  'section-range',
  'btn-section-toggle',
  'welcome-drop-note',
  'btn-boot-system',
  'btn-archive-backup',
  'btn-stage-only',
  'stage-only-exit',
  'btn-go-stage',
  'btn-go-bench',
  'viewport-annotation-hint-text',
  'measurement-scale-row',
  'measurement-scale-input',
  'btn-measurement-scale-apply',
  'version-compare-panel',
  'viewer-missing-model',
  'btn-version-compare-pick',
  'version-compare-input',
  'archive-storage-note',
  'btn-demo-run',
  'btn-pitch-run',
  'btn-final-pass',
  'flow-coach',
  'beginner-flow',
  'btn-beginner-import',
  'beginner-reveal-status',
  'btn-beginner-pitch',
  'timeline-editor',
  'btn-toggle-timeline',
  'btn-collab-toggle',
  'collab-module-status',
  'btn-ai-chat-toggle',
  'ai-key-status',
  'btn-use-api-key-session',
  'btn-clear-api-key',
  'mobile-toolbar',
  'btn-quality-boost',
  'quality-boost-status',
  'material-view-control',
  'material-view-status',
  'material-view-detail',
  'tutorial-prompt-modal',
  'tutorial-overview',
  'tutorial-progress-rail',
  'btn-header-share-link',
  'import-quality-card',
  'import-quality-status',
  'import-quality-source',
  'import-quality-meshes',
  'import-quality-fit',
  'import-reliability-type',
  'import-reliability-scale',
  'import-reliability-parts',
  'import-reliability-risk',
  'import-quality-note',
  'import-quality-next-action',
  'import-quality-action-text',
  'btn-import-quality-action',
  'import-quality-action-button-label',
  'demo-preset-status',
  'demo-pack-panel',
  'demo-pack-status',
  'btn-export-demo-pack',
  'rehearsal-pack-panel',
  'rehearsal-pack-status',
  'btn-export-rehearsal-pack',
  'share-link-panel',
  'share-link-status',
  'share-link-detail',
  'btn-copy-share-link',
  'btn-export-share-state',
  'btn-copy-exhibition-link',
  'btn-copy-reveal-link',
  'clip-export-panel',
  'clip-export-status',
  'btn-record-clip-3s',
  'btn-record-clip-5s',
  'presenter-notes-panel',
  'presenter-notes-status',
  'presenter-note-input',
  'btn-save-presenter-note',
  'btn-export-presenter-notes',
  'measurements-panel',
  'measurements-status',
  'measurements-list',
  'btn-export-measurements',
  'btn-clear-measurements',
  'btn-export-handoff-pack',
  'client-brief-panel',
  'client-brief-status',
  'btn-export-client-brief',
  'handoff-pack-status',
  'handoff-check-model',
  'handoff-check-demo',
  'handoff-check-timeline',
  'handoff-check-export',
  'handoff-part-map-summary',
  'handoff-part-map-count',
  'handoff-next-action',
  'handoff-next-action-text',
  'final-readiness-panel',
  'final-readiness-score',
  'final-readiness-label',
  'final-readiness-detail',
  'final-pass-panel',
  'final-pass-status',
  'final-pass-detail',
  'final-pass-check-model',
  'final-pass-check-hq',
  'final-pass-check-snapshot',
  'final-pass-check-export',
  'btn-run-final-pass',
  'beta-readiness-panel',
  'beta-readiness-status',
  'beta-check-webgl',
  'beta-check-cdn',
  'beta-check-storage',
  'beta-check-model',
  'beta-check-snapshot',
  'launch-readiness-panel',
  'launch-readiness-status',
  'launch-check-guide',
  'launch-check-import',
  'launch-check-performance',
  'launch-check-snapshot',
  'launch-check-export',
  'launch-check-docs',
  'launch-readiness-fill',
  'launch-readiness-detail',
  'btn-run-launch-check',
  'beta-ops-panel',
  'beta-ops-status',
  'ops-check-test',
  'ops-check-perf',
  'ops-check-errors',
  'ops-check-examples',
  'ops-check-package',
  'ops-check-deploy',
  'beta-ops-detail',
  'btn-export-beta-test-plan',
  'btn-start-beta-session',
  'btn-run-performance-benchmark',
  'btn-export-error-report',
  'btn-export-example-pack',
  'btn-export-deploy-checklist',
  'btn-export-release-package',
  'beta-session-panel',
  'beta-session-status',
  'beta-session-timer',
  'beta-session-progress',
  'beta-task-scene',
  'beta-task-material',
  'beta-task-part',
  'beta-task-structure',
  'beta-task-handoff',
  'beta-session-friction',
  'btn-beta-session-reset',
  'btn-beta-session-export',
  'btn-beta-session-close',
  'project-snapshot-panel',
  'project-snapshot-status',
  'btn-save-project-snapshot',
  'btn-restore-project-snapshot',
  'btn-export-project-snapshot',
  'portable-project-row',
  'portable-project-status',
  'portable-project-detail',
  'btn-export-portable-project',
  'btn-import-portable-project',
  'portable-project-input',
  'btn-part-scan',
  'btn-part-scan-card',
  'btn-part-scan-prev',
  'btn-part-scan-next',
  'part-scan-panel',
  'part-scan-title',
  'part-scan-desc',
  'part-scan-counter',
  'part-scan-map',
  'part-scan-map-count',
  'part-scan-map-track',
  'gesture-pilot-panel',
  'gesture-pilot-mode',
  'gesture-pilot-fill',
  'gesture-pilot-spin',
  'gesture-pilot-explode',
  'presentation-mode-status',
  'btn-share-qr',
  'qr-share-modal',
  'qr-canvas-holder',
  'btn-qr-copy',
  'stage-tools',
  'btn-stage-pointer',
  'btn-stage-timer',
  'pointer-hud',
  'btn-pointer-clear',
  'pitch-timer',
  'pitch-timer-time',
  'btn-timer-start',
  'btn-timer-reset',
  'btn-narrate-notes',
  'btn-narrate-stop',
  'viewer-shell',
  'viewer-mode-label',
  'viewer-product-name',
  'viewer-status',
  'btn-viewer-play',
  'btn-viewer-replay-reveal',
  'btn-viewer-reset-camera',
  'btn-viewer-part-prev',
  'viewer-part-label',
  'btn-viewer-part-next',
  'btn-viewer-fullscreen',
  'btn-viewer-open-studio',
  'compare-scenes-panel',
  'compare-scenes-status',
  'compare-scene-a-summary',
  'compare-scene-b-summary',
  'btn-capture-compare-a',
  'btn-capture-compare-b',
  'btn-preview-compare-a',
  'btn-preview-compare-b',
  'btn-copy-compare-link',
  'viewer-compare-group',
  'reveal-experience',
  'reveal-phase-count',
  'reveal-kicker',
  'reveal-title',
  'reveal-detail',
  'btn-reveal-skip',
];

const appNeedles = [
  'scripts/holosyn-timeline.js so the',
  // The archive must carry the imported model, not settings alone. Without
  // these, a restore silently hands the presenter a demo preset under their
  // own product name.
  'prototypeRecord.modelGlb = glb;',
  'function applyArchiveDrawerCopy',
  'function captureArchiveThumbnail',
  'function initStageOnlyMode',
  'function isStageModeRequested',
  'function initDoorLinks',
  "window.matchMedia('(pointer: coarse)')",
  'function applyPointerHintCopy',
  // A dimension the maker cannot trust is worse than none: mmPerUnit was a
  // hardcoded 250, so a 100mm cube measured 25mm.
  'function setMeasurementScale',
  'function formatMeasurementDistance',
  'function deriveMeasurementScaleFromImport',
  'function applyMeasurementScaleFromInput',
  // Import risk is measured on this machine, not guessed from vertex count.
  // A dropped assembly must not lose parts: merge reached only GLTF, and the
  // async readers raced so the last writer won.
  // Links and snapshots made before the scale fix carry fabricated
  // millimetres; they must not come back looking measured.
  "const scaleBasis = ['gltf', 'user'].includes(measurement.scaleBasis) ? measurement.scaleBasis : 'legacy';",
  "if (measurement.scaleBasis === 'legacy') {",
  // BENCH promised version comparison; it must overlay on one scale and
  // stay out of exports.
  'function loadVersionGhost',
  'function syncVersionGhost',
  'function withVersionGhostHidden',
  'function versionDeltaComparable',
  // Inner difference: distance to the surface, both directions.
  'function pointTriangleDistanceSq',
  'function nearestSurfaceDistance',
  'const v1ToV2 = await measureOneWay(v1Verts, v2Tris, tolerance,',
  'function dedupePoints',
  'function yieldToBrowser',
  'if (i < n) await yieldToBrowser();',
  'versionYieldWaiters.push(resolve);',
  'function syncSectionView',
  'async function analyzePrintMesh',
  'parts.push(await analyzePrintMesh(node, toRoot, weldStep));',
  'function syncPrintCheck',
  'function computeOverhangs',
  'function compareOverhangDirections',
  'function buildOrientedStl',
  'function checkBedFit',
  'async function findIslands',
  'function scheduleIslandCheck',
  'function islandCountFor',
  'async function setHandLinkActive',
  'function applyHandGestures',
  'async function runIslandSweep',
  'function solidCentre',
  'function hullMargin',
  'function computeStanding',
  'function thinWallCast',
  'color: new THREE.Color(0xff9f0a).convertSRGBToLinear(),',
  'color: new THREE.Color(0xbf5af2).convertSRGBToLinear(),',
  'return best < Infinity && bestFacing < 0 ? best : Infinity;',
  "|| (typeof thinWallState !== 'undefined' && thinWallState.active)) {",
  "const PRINT_BED_KEY = 'holosyn_print_bed';",
  "'+y': (x, y, z) => [x, -z, y],",
  'modelGroup.userData.sourceName = name;',
  "|| (typeof overhangState !== 'undefined' && overhangState.active)",
  'function syncOverhangOverlay',
  'modelGroup.userData.sourceExtension = meta.merge && prior && prior !== ext ? \'mixed\' : ext;',
  'const mirrored = m.determinant() < 0;',
  'const bars = new THREE.InstancedMesh(',
  "if (typeof syncPrintCheck === 'function') syncPrintCheck();",
  "runStartup('initPrintCheckControls', () => initPrintCheckControls());",
  'const open = [].concat(...printCheckResult.parts.map(p => p.openEdges));',
  'if (renderer && !renderer.localClippingEnabled) renderer.localClippingEnabled = true;',
  "if ((typeof sectionState !== 'undefined' && sectionState.active)",
  'function sectionHidesPoint',
  'function visibleSectionHits',
  "if (typeof syncSectionView === 'function') syncSectionView();",
  "runStartup('initSectionControls', () => initSectionControls());",
  'side: THREE.BackSide,',
  'function focusVersionDeviationPoint',
  'function clearVersionDeviationMarker',
  'if (d > max) { max = d; maxIndex = i; }',
  "marker.raycast = () => {};",
  'function holdDropUntilBoot',
  'holdDropUntilBoot(e.dataTransfer.files);',
  'setTimeout(() => handleUploadFiles(held), 350);',
  'const v2Tris = collectRawTriangles(versionGhost, ghostInverse);',
  // One missing script must not stop the boot button from being wired.
  'const runStartup = (name, init) => {',
  // A link never carries the model: the viewer must not show a substitute
  // under the sender's product name, and the sender must be told.
  "state.linkedModelMissing = snapshot?.model?.activePreset === 'custom' && !uploadedMeshGroup;",
  'function showLinkedModelMissing',
  'function noteModelNotInLink',
  // Presenting shortcuts must not act on folded STAGE tools in BENCH.
  'function stageShortcutBlockedOnBench',
  'function setWelcomeFocusTrap',
  'if (!state.viewerMode) setWelcomeFocusTrap(true);',
  'if (stageShortcutBlockedOnBench()) return;',
  'if (state.linkedModelMissing) return false;',
  "runStartup('initStageOnlyMode', () => initStageOnlyMode());",
  "runStartup('applyShareStateFromUrl', () => applyShareStateFromUrl());",
  "runLate('initArchiveSystem', () => initArchiveSystem());",
  'const triangles = parsedStl.userData.stlTriangleCount || 0;',
  'return withVersionGhostHidden(() => exportActiveModelGlbInner());',
  'return withVersionGhostHidden(() => exportGLTFInner());',
  'group.userData.sourceSize = { x: size.x, y: size.y, z: size.z };',
  'function mergeOrReplaceImport',
  'async function handleUploadFiles',
  'await processCustomUpload(list[index], index > 0);',
  'uploadedMeshGroup = mergeOrReplaceImport(parsedStl, merge);',
  'uploadedMeshGroup = mergeOrReplaceImport(parsedObj, merge);',
  'function measureFrameCostMs',
  "warnings.push('SLOW_FRAME')",
  'function parseStl',
  'function isBinaryStl',
  "} else if (ext === 'stl') {",
  "const known = (ext === 'glb' || ext === 'gltf') ? 1000 : 0;",
  'if (meta.merge && state.measurementScale.basis !== \'none\') {',
  'viewport-annotation-hint-text',
  "url.searchParams.set('stage', '1');",
  'function applyBenchCopy',
  "classList.toggle('bench-mode', state.benchMode)",
  // Persisting a setting must never block applying it.
  'function rememberSetting',
  'function persistPresenterNotes',
  'function persistSavedMeasurements',
  'function loadSavedMeasurements',
  // Recording must negotiate a format the browser actually has, and must not
  // report a save for an empty clip.
  "'video/mp4;codecs=avc1',",
  'if (blob.size === 0) {',
  'recorder.onerror = event => {',
  'function loadPresenterNotes',
  'const persisted = persistPresenterNotes();',
  "rememberSetting('holosyn_lang', lang);",
  "rememberSetting('holosyn_uimode', mode);",
  'const storage = canUseLocalStorage() ? getBrowserStorage() : null;',
  'function setStageOnly',
  'if (state.stageOnly) {',
  'function getModelScreenRect',
  'thumbnail: captureArchiveThumbnail(),',
  'if (proto.thumbnail) {',
  'exportPortableProjectBundle();',
  'if (proto.modelGlb) {',
  'parsePortableGlb(proto.modelGlb.slice(0))',
  "url.searchParams.delete('stage');",
  "customImageBase64: state.imageUploaded ? state.customImageBase64 : null,",
  'const samplePrototypeCatalog',
  'const demoPresetScenarios',
  'function initProductizationControls',
  'function applyDemoPreset',
  'function exportHandoffManifest',
  'function buildDemoPackData',
  'function exportDemoPack',
  'function buildClientBriefMarkdown',
  'function exportClientBriefMarkdown',
  'function buildRehearsalRunbookMarkdown',
  'function exportRehearsalPack',
  'rehearsalRunbookMarkdown',
  'function getRehearsalRiskList',
  'function buildPartMapSummary',
  'window.HolosynClientBrief',
  'function getImportQualityActionDefaults',
  'function getImportReliabilityReport',
  'function updateImportQualityFromModel',
  'reliabilityRisk',
  'function runImportQualityAction',
  'function updateHandoffPackStatus',
  'function updateHandoffPartMapStatus',
  'function getHandoffNextAction',
  'function updateHandoffNextAction',
  'function runHandoffChecklistAction',
  'box.dataset.handoffAction',
  'function getFinalReadinessSummary',
  'function updateFinalReadinessScore',
  'function getLaunchReadinessSummary',
  'function updateLaunchReadinessPanel',
  'function runLaunchReadinessCheck',
  'launchReadiness: getLaunchReadinessSummary()',
  'function getBetaOpsSummary',
  'function updateBetaOpsPanel',
  'function buildBetaTestPlanMarkdown',
  'function runPerformanceBenchmark',
  'function buildErrorReportData',
  'function buildExamplePackData',
  'function buildDeploymentChecklistMarkdown',
  'function buildBetaReleasePackageData',
  'betaOps: getBetaOpsSummary()',
  'window.getBetaOpsSummary = getBetaOpsSummary',
  'function isBetaTestSessionRequested',
  'function startBetaTestSession',
  'document.body.appendChild(panel)',
  'function updateBetaTestSession',
  'function resetExplodedStateForBetaSession',
  'function buildBetaSessionReport',
  'function exportBetaSessionReport',
  'function sanitizeBetaSessionError',
  'window.HolosynBetaSession',
  "url.searchParams.delete('test')",
  "holosynReport: 'anonymous-beta-session-v1'",
  'const finalReadiness = getFinalReadinessSummary()',
  'final: handoffManifest.finalReadiness',
  'function getFinalPassSummary',
  'function updateFinalPassPanel',
  'function runFinalPass',
  'quality: {',
  'finalPass: getFinalPassSummary()',
  'function updateBetaReadinessPanel',
  'function buildProjectSnapshot',
  'function saveProjectSnapshot',
  'function restoreProjectSnapshot',
  'function exportProjectSnapshot',
  'function applyProjectSnapshot',
  'function setMaterialView',
  'function applyMaterialView',
  'function updateMaterialViewUi',
  'function cloneMaterialSet',
  'function captureMaterialOpacity',
  'function restoreMaterialOpacity',
  'productMaterial',
  'hologramMaterial',
  'productColor: o.pc ||',
  "state.materialView === 'product'",
  'function exportPortableProjectBundle',
  'function importPortableProjectBundle',
  'function exportActiveModelGlb',
  'function sha256ArrayBuffer',
  'function updatePortableProjectPanel',
  "holosynBundle: 'portable-project-v1'",
  'function runThirtySecondPitch',
  'function updateBeginnerFlowUi',
  'function preparePitchShareUrl',
  'function buildShareState',
  'function buildCompactShareSnapshot',
  'function copyShareLink',
  'function applyShareStateFromUrl',
  'function recordViewportClip',
  'function savePresenterNote',
  'function buildPresenterNotesMarkdown',
  'function exportMeasurements',
  'function rebuildSavedMeasurementVisuals',
  'function normalizePresenterNotes',
  'function normalizeSavedMeasurements',
  'function createCaliperBadge',
  'presenterNotes: state.presenterNotes',
  'savedMeasurements: state.savedMeasurements',
  'function createForgeExoSuitGeometry',
  'function applyPartPalette',
  'function initVoiceRecognition',
  'const fanExperimentConfig',
  'function applyLocalFanExperimentCopy',
  'const partScanRoleHints',
  'const defaultCustomPartAnnotations',
  'function inferImportedPartRole',
  'function rebuildCustomPartAnnotations',
  'function setPartScanActive',
  'function cyclePartScan',
  'function renderPartScanMap',
  'function jumpToPartScanIndex',
  'partMap: buildPartMapSummary()',
  'partMap: handoffManifest.partMap',
  'nextAction: getHandoffNextAction()',
  'function applyPartScanVisuals',
  'child instanceof THREE.Group || child.isMesh',
  'function syncPartScanLayout',
  'function initGesturePilotControls',
  'function setGestureExplodedLevel',
  'function updateGesturePilotPanel',
  'presentationPartScanWasActive',
  'paletteWireOpacity',
  'visualQualityBoost: true',
  'function getRenderPixelRatioCap',
  'function getRenderPixelRatio',
  'function getSpecCardExportScale',
  'function toggleQualityBoost',
  'renderer.setPixelRatio(getRenderPixelRatio())',
  'ctx.scale(exportScale, exportScale)',
  'ctx.imageSmoothingQuality',
  'EXPORT RESOLUTION:',
  'new THREE.UnrealBloomPass',
  'Rendering high-definition specification card composite',
  'Force a full high-fidelity render frame immediately',
  'EXO BUILD-II PROTOTYPE',
  'FORGE DYNAMICS',
  'faceplate',
  'eye-r',
  'reactor-core',
  'palm-emitter-r',
  'boot-jet-r',
  "preset: 'exosuit'",
  'function openQrShareModal',
  'function tryBuildQr',
  'matrix.getModuleCount() > maxQrModules',
  'function toggleStagePointer',
  'function renderStagePointer',
  'function startPitchTimer',
  'function updatePitchTimerDisplay',
  'function narratePresenterNotes',
  'function initStageTools',
  "event.shiftKey && event.key.toLowerCase() === 'p'",
  'if (e.shiftKey) break;',
  'function isViewerModeRequested',
  'function initViewerMode',
  'function refreshViewerModeUi',
  'function getStudioUrlFromViewer',
  'function captureComparisonScene',
  'function applyComparisonScene',
  'function copyComparisonLink',
  'function normalizeComparisonPayload',
  'function updateComparisonPanel',
  'function isExhibitionModeRequested',
  'function startExhibitionMode',
  'function toggleExhibitionPlayback',
  'function scheduleExhibitionComparisonCycle',
  'function copyExhibitionLink',
  'function isRevealModeRequested',
  'function startRevealExperience',
  'function finishRevealExperience',
  'function applyRevealPhase',
  'function updateRevealOverlay',
  'function copyRevealLink',
  'window.HolosynReveal',
  "holosynComparison: 'scene-comparison-v1'",
  "holosynComparisonScene: 'comparison-scene-v1'",
  'includeComparison: true',
  'exhibit: true',
  "url.searchParams.set('exhibit', '1')",
  "url.searchParams.set('reveal', '1')",
  "url.searchParams.set('compare', state.comparison.activeSlot)",
  "searchParams.get('compare')",
  "url.searchParams.set('viewer', '1')",
  "baseUrl.searchParams.set('viewer', '1')",
  'if (state.viewerMode) return;',
  'if (!state.viewerMode) savePreferences();',
  'if (!copied) {',
];

const timelineNeedles = [
  'function initTimelineEditor',
  'function setTimelinePanelOpen',
  'function captureKeyframe',
  'function exportTimelineAsJSON',
  'function importTimelineFromJSON',
  'function playTimeline',
  'function pauseTimeline',
  'function updateTimelinePlayback',
  'materialView: state.materialView',
  'markHandoffExportReady',
  'function handleRemoteTimeline',
  'function handleRemoteKeyframes',
  'window.HolosynTimeline',
];

const managerNeedles = [
  'const CollabManager',
  'isPeerAvailable()',
  'typeof window.Peer',
  'new window.Peer',
  'showPeerUnavailable()',
  'const AiAssistantManager',
  'readStorage(scope, key)',
  'updateKeyStatus()',
  'markTourSignal(value)',
  'dismissPrompt()',
  'isBetaTestSessionRequested',
  'renderTourMap(containerId, steps, currentIndex = null)',
  'window.CollabManager = CollabManager',
  'materialView: state.materialView',
  'window.AiAssistantManager = AiAssistantManager',
  'window.TutorialManager = TutorialManager',
];

const cssNeedles = [
  '.print-bed-inputs {',
  '.overhang-dir-best {',
  '.overhang-up-btn.active {',
  '.print-check-row.is-bad strong {',
  '.section-axis-btn.active {',
  '.version-deviation-goto {',
  '.welcome-drop-note[hidden] { display: none; }',
  // Hiding the panels alone left the stage in the first grid cell, and the
  // hidden attribute does nothing without this override.
  'body.stage-only #app-container',
  'body.bench-mode #btn-header-share-link,',
  'body.bench-mode #mobile-toolbar [data-action="timeline"]',
  'body.linked-model-missing #reveal-experience',
  'body.linked-model-missing .viewer-controlbar',
  'body.bench-mode #stage-pointer-canvas,',
  'body.stage-only #hud-center-stage',
  '[hidden] {',
  '.timeline-editor-panel.panel-open',
  '#tutorial-prompt-modal.tutorial-prompt-dock',
  '.tutorial-progress-rail',
  '.collab-module-status.unavailable',
  '.ai-key-status.session',
  '#viewport-annotation-hint',
  '.import-quality-card',
  '.import-reliability-grid',
  '.import-quality-next-action',
  '.import-quality-action-copy',
  '.import-quality-action-btn',
  '.demo-presets-panel',
  '.flow-pitch-btn',
  '.beginner-flow',
  '.ui-beginner .flow-coach',
  '.beginner-material-btn.active',
  '.demo-pack-panel',
  '.demo-pack-copy',
  '.rehearsal-pack-panel',
  '.rehearsal-pack-copy',
  '.share-link-panel',
  '.clip-export-panel',
  '.presenter-notes-panel',
  '.measurements-panel',
  '.measurement-row',
  '.handoff-pack-panel',
  '.client-brief-panel',
  '.client-brief-copy',
  '.handoff-checklist button.done',
  '.handoff-part-map-summary.ready',
  '.handoff-next-action.ready',
  '.handoff-next-action.blocked',
  '.handoff-next-action:hover',
  '.final-readiness-panel.handoff',
  '.final-readiness-panel.rehearsal',
  '.final-readiness-detail',
  '.beta-readiness-panel',
  '.beta-checklist span.pass',
  '.launch-readiness-panel',
  '.launch-readiness-panel.ready',
  '.launch-checklist span.pass',
  '.launch-readiness-meter',
  '.beta-ops-panel',
  '.beta-ops-panel.ready',
  '.beta-ops-checklist span.pass',
  '.beta-ops-actions',
  '.beta-session-panel',
  '.beta-session-panel.complete',
  '.beta-session-tasks li.done',
  '.beta-session-rating button.active',
  '.project-snapshot-panel',
  '.project-snapshot-actions',
  '.portable-project-row',
  '.portable-project-actions',
  '.portable-project-row.is-busy',
  '.part-scan-panel.active',
  '.part-scan-map-chip.active',
  '.part-scan-map-track',
  '.part-scan-toggle.active',
  '.insight-icon-btn.active',
  '.annotation-badge.part-scan-focus',
  '.gesture-pilot-panel',
  '.gesture-pilot-panel.active',
  '.gesture-pilot-readouts',
  '.quality-boost-btn.active',
  '.material-view-control',
  '.material-view-segment',
  '.material-view-btn.active',
  '.quality-boost-btn:focus-visible',
  '.flow-final-btn.locked',
  '.final-pass-panel.locked',
  '.final-pass-checks span.pass',
  '#presentation-mode-status',
  '.stage-tools',
  '.stage-tool-btn[aria-pressed="true"]',
  '#stage-pointer-canvas.active',
  '.pointer-hud',
  '.pointer-mode-btn.active',
  '.pitch-timer',
  '.pitch-timer.pace-over .pitch-timer-time',
  '.qr-modal-content',
  '.qr-canvas-holder',
  'body.viewer-mode #app-container',
  'body.viewer-mode #hud-center-stage',
  '.viewer-topbar',
  '.viewer-controlbar',
  '.viewer-material-btn.active',
  '.compare-scenes-panel',
  '.viewer-compare-btn.active',
  'body.viewer-has-comparison .viewer-controlbar',
  'body.exhibition-mode.exhibition-idle',
  'body.exhibition-mode.exhibition-idle .viewer-controlbar',
  'body.exhibition-mode.exhibition-idle #annotations-container',
  '#reveal-experience',
  'body.reveal-running .viewer-controlbar',
  '#reveal-experience[data-phase="material"]',
  '.reveal-signature',
  '.reveal-progress span.is-active',
  '.viewer-reveal-replay',
];

const forbiddenPublicNeedles = [
  ['Iron', ' Man'].join(''),
  ['Sta', 'rk'].join(''),
  ['ST', 'ARK'].join(''),
  ['Mar', 'vel'].join(''),
  ['Av', 'enger'].join(''),
  ['Mark', '-LXXXV'].join(''),
  ['Mark', ' 7'].join(''),
  ['MARK', ' II'].join(''),
  ['media', '__'].join(''),
  ['.ge', 'mini'].join(''),
  ['antigravity', '/brain'].join(''),
  ['iron', 'man_pc'].join(''),
];

const removedScratchFiles = [
  'make_pc.py',
  'replace.py',
  'restore.py',
  ['assets/', 'iron', 'man_pc.json'].join(''),
  'assets/blueprints/mk6.png',
  'assets/blueprints/mk7.png',
  'assets/blueprints/mk_render.png',
];

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

async function assertMissing(file) {
  try {
    await access(file);
    throw new Error(`Scratch artifact should be removed: ${file}`);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
}

async function main() {
  if (bundleRoot) {
    await verifyDeployBundle(bundleRoot);
    return;
  }

  for (const file of requiredFiles) {
    await readFile(file, 'utf8');
  }
  for (const file of requiredAssetFiles) {
    await access(file);
  }

  const [html, css, appCore, audioJs, voiceJs, pyramidJs, stlJs, sampleModelsJs, versionJs, sectionJs, printCheckJs, wallJs, islandsJs, handLinkJs, portableJs, archiveJs, shareLinksJs, recordsJs, mediaJs, handoffJs, betaOpsJs, stageToolsJs, stageOnlyJs, timelineJs, managerJs] = await Promise.all([
    readFile('index.html', 'utf8'),
    readFile('index.css', 'utf8'),
    readFile('app.js', 'utf8'),
    readFile('scripts/holosyn-audio.js', 'utf8'),
    readFile('scripts/holosyn-voice.js', 'utf8'),
    readFile('scripts/holosyn-pyramid.js', 'utf8'),
    readFile('scripts/holosyn-stl-parser.js', 'utf8'),
    readFile('scripts/holosyn-sample-models.js', 'utf8'),
    readFile('scripts/holosyn-version-compare.js', 'utf8'),
    readFile('scripts/holosyn-section.js', 'utf8'),
    readFile('scripts/holosyn-print-check.js', 'utf8'),
    readFile('scripts/holosyn-wall-thickness.js', 'utf8'),
    readFile('scripts/holosyn-islands.js', 'utf8'),
    readFile('scripts/holosyn-hand-link.js', 'utf8'),
    readFile('scripts/holosyn-portable-project.js', 'utf8'),
    readFile('scripts/holosyn-archive.js', 'utf8'),
    readFile('scripts/holosyn-share-links.js', 'utf8'),
    readFile('scripts/holosyn-presenter-records.js', 'utf8'),
    readFile('scripts/holosyn-media-exports.js', 'utf8'),
    readFile('scripts/holosyn-handoff-docs.js', 'utf8'),
    readFile('scripts/holosyn-beta-ops.js', 'utf8'),
    readFile('scripts/holosyn-stage-tools.js', 'utf8'),
    readFile('scripts/holosyn-stage-only.js', 'utf8'),
    readFile('scripts/holosyn-timeline.js', 'utf8'),
    readFile('scripts/holosyn-pro-managers.js', 'utf8'),
  ]);

  // app.js was split into classic scripts that share one global scope, so the
  // checkpoints below are about the app as a whole, not about one file.
  const appJs = [appCore, audioJs, voiceJs, pyramidJs, stlJs, sampleModelsJs, versionJs, sectionJs, printCheckJs, wallJs, islandsJs, handLinkJs, portableJs, archiveJs, shareLinksJs, recordsJs, mediaJs, handoffJs, betaOpsJs, stageToolsJs, stageOnlyJs].join('\n');

  await assertLocalAssetsExist(html);

  // Relative og:image renders no preview on most crawlers, and a shared link
  // is the core flow — so keep these absolute and keep the file shipping.
  for (const prop of ['og:image', 'twitter:image']) {
    const attr = prop.startsWith('og:') ? 'property' : 'name';
    const match = html.match(new RegExp(`<meta ${attr}="${prop}" content="([^"]+)"`));
    assert(match, `Missing ${prop} meta tag`);
    assert(/^https:\/\//.test(match[1]), `${prop} must be an absolute URL, got: ${match[1]}`);
    const file = match[1].split('/').pop();
    await access(file);
  }

  for (const file of removedScratchFiles) {
    await assertMissing(file);
  }

  for (const id of htmlSelectors) {
    assert(html.includes(`id="${id}"`), `Missing #${id} in index.html`);
  }
  assert(html.includes('data-action="timeline"'), 'Missing mobile timeline action');
  assert(html.includes('라이브 포인터 / 화면에 표시 (Shift+P)'), 'Live pointer shortcut label is stale');
  assert(html.includes('index.css?v=20261214-hand2'), 'CSS cache version is stale');
  assert(html.includes('app.js?v=20261214-hand2'), 'Core JS cache version is stale');
  assert(html.includes('scripts/holosyn-timeline.js?v=20261214-hand2'), 'Timeline script tag is missing or stale');
  assert(html.includes('scripts/holosyn-pro-managers.js?v=20261214-hand2'), 'Pro managers script tag is missing or stale');
  assert(html.includes('vendor/three/three.min.js'), 'Bundled Three.js runtime is missing');
  assert(html.includes('vendor/lucide/lucide.min.js'), 'Bundled Lucide runtime is missing');
  assert(html.includes('vendor/qrcode/qrcode.js'), 'Bundled QR runtime is missing');
  assert(html.includes('vendor/fonts/fonts.css'), 'Bundled font stylesheet is missing');
  for (const externalRuntime of ['fonts.googleapis.com', 'fonts.gstatic.com', 'unpkg.com', 'cdn.jsdelivr.net', 'cdnjs.cloudflare.com']) {
    assert(!html.includes(externalRuntime), `External runtime dependency found in index.html: ${externalRuntime}`);
  }
  assert(html.includes("get('viewer') === '1'"), 'Viewer mode must be detected before first paint');
  assert(html.includes("initialParams.get('exhibit') === '1'"), 'Exhibition mode must be detected before first paint');
  assert(html.includes("initialParams.get('reveal') === '1'"), 'Reveal mode must be detected before first paint');
  assert(html.includes('data-viewer-material="hologram"'), 'Viewer hologram material control is missing');
  assert(html.includes('data-viewer-material="product"'), 'Viewer product material control is missing');
  assert(html.includes('data-viewer-material="hybrid"'), 'Viewer hybrid material control is missing');
  assert(html.includes('data-viewer-comparison="a"'), 'Viewer comparison A control is missing');
  assert(html.includes('data-viewer-comparison="b"'), 'Viewer comparison B control is missing');
  assert(html.includes('id="handoff-next-action" class="handoff-next-action" type="button"'), 'Handoff next action should be clickable');
  assert(html.includes('id="final-readiness-panel" class="final-readiness-panel setup"'), 'Final readiness panel is missing');
  assert(html.includes('data-handoff-action="model"'), 'Handoff model jump action is missing');
  assert(html.includes('data-handoff-action="demo"'), 'Handoff demo jump action is missing');
  assert(html.includes('data-handoff-action="timeline"'), 'Handoff timeline jump action is missing');
  assert(html.includes('data-handoff-action="export"'), 'Handoff export jump action is missing');
  assert(html.includes('id="demo-presets-panel"'), 'Demo presets panel is missing');
  assert(html.includes('class="demo-pack-panel"'), 'Demo pack panel is missing');
  assert(html.includes('class="rehearsal-pack-panel"'), 'Rehearsal pack panel is missing');
  assert(html.includes('class="share-link-panel"'), 'Share link panel is missing');
  assert(html.includes('class="clip-export-panel"'), 'Clip export panel is missing');
  assert(html.includes('class="presenter-notes-panel"'), 'Presenter notes panel is missing');
  assert(html.includes('class="measurements-panel"'), 'Measurements panel is missing');
  assert(html.includes('class="handoff-pack-panel"'), 'Handoff pack panel is missing');
  assert(html.includes('class="client-brief-panel"'), 'Client brief panel is missing');
  assert(html.includes('class="beta-readiness-panel"'), 'Beta readiness panel is missing');
  assert(html.includes('class="launch-readiness-panel"'), 'Launch readiness panel is missing');
  assert(html.includes('class="beta-ops-panel"'), 'Beta ops panel is missing');
  assert(html.includes('data-beta-rating="5"'), 'Beta session satisfaction control is missing');
  assert(html.includes('maxlength="600"'), 'Beta session friction note must stay bounded');
  assert(html.includes('class="project-snapshot-panel"'), 'Project snapshot panel is missing');
  assert(html.includes('data-preset="exosuit"'), 'Exo Suit preset button is missing');
  assert(html.includes('data-demo-preset="suit"'), 'Suit Lab demo preset is missing');

  // Every browser script the page loads must actually be referenced by it — a
  // module that exists but is never included is worse than one that is missing.
  for (const module of ['holosyn-audio', 'holosyn-voice', 'holosyn-pyramid', 'holosyn-stl-parser', 'holosyn-sample-models', 'holosyn-version-compare', 'holosyn-section', 'holosyn-print-check', 'holosyn-wall-thickness', 'holosyn-islands', 'holosyn-hand-link', 'holosyn-portable-project', 'holosyn-archive', 'holosyn-share-links', 'holosyn-presenter-records', 'holosyn-media-exports', 'holosyn-handoff-docs', 'holosyn-beta-ops', 'holosyn-stage-tools', 'holosyn-stage-only', 'holosyn-timeline', 'holosyn-pro-managers']) {
    assert(html.includes(`scripts/${module}.js?v=`), `index.html does not load scripts/${module}.js`);
  }

  // Load-order guard. The browser scripts share one global scope, but a
  // statement that runs at load time — `if (...) { window.x = fn }` at column
  // 0 — can only see declarations from files loaded before it. Referencing a
  // function from a later file throws there and aborts the rest of that file,
  // leaving every later `let` in its temporal dead zone. Syntax checks pass;
  // the app dies on boot. This caught nothing until it was written, then
  // caught exactly that.
  const loadOrder = [
    ['app.js', appCore],
    ['scripts/holosyn-audio.js', audioJs],
    ['scripts/holosyn-voice.js', voiceJs],
    ['scripts/holosyn-pyramid.js', pyramidJs],
    ['scripts/holosyn-stl-parser.js', stlJs],
    ['scripts/holosyn-sample-models.js', sampleModelsJs],
    ['scripts/holosyn-version-compare.js', versionJs],
    ['scripts/holosyn-section.js', sectionJs],
    ['scripts/holosyn-print-check.js', printCheckJs],
    ['scripts/holosyn-wall-thickness.js', wallJs],
    ['scripts/holosyn-islands.js', islandsJs],
    ['scripts/holosyn-hand-link.js', handLinkJs],
    ['scripts/holosyn-portable-project.js', portableJs],
    ['scripts/holosyn-archive.js', archiveJs],
    ['scripts/holosyn-share-links.js', shareLinksJs],
    ['scripts/holosyn-presenter-records.js', recordsJs],
    ['scripts/holosyn-media-exports.js', mediaJs],
    ['scripts/holosyn-handoff-docs.js', handoffJs],
    ['scripts/holosyn-beta-ops.js', betaOpsJs],
    ['scripts/holosyn-stage-tools.js', stageToolsJs],
    ['scripts/holosyn-stage-only.js', stageOnlyJs],
    ['scripts/holosyn-timeline.js', timelineJs],
    ['scripts/holosyn-pro-managers.js', managerJs],
  ];
  const declaredIn = (src) => new Set(
    [...src.matchAll(/^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)|^(?:const|let|var)\s+([A-Za-z_$][\w$]*)/gm)]
      .map(m => m[1] || m[2])
  );
  const topLevelStatements = (src) => {
    const lines = src.split('\n');
    const blocks = [];
    for (let i = 0; i < lines.length; i++) {
      if (!/^(?:if\s*\(|window\.|document\.)/.test(lines[i])) continue;
      let j = i;
      if (/\{\s*$/.test(lines[i]) || /=\s*\{\s*$/.test(lines[i])) {
        while (j < lines.length && !/^[}\]]\s*;?\s*$/.test(lines[j])) j++;
      }
      blocks.push({ line: i + 1, text: lines.slice(i, j + 1).join('\n') });
      i = j;
    }
    return blocks;
  };
  for (let i = 0; i < loadOrder.length; i++) {
    const [file, src] = loadOrder[i];
    const laterNames = new Map();
    for (let k = i + 1; k < loadOrder.length; k++) {
      for (const name of declaredIn(loadOrder[k][1])) laterNames.set(name, loadOrder[k][0]);
    }
    for (const block of topLevelStatements(src)) {
      // DOMContentLoaded / visibilitychange handlers run later, after every script has loaded.
      if (/^document\.addEventListener\(/.test(block.text)) continue;
      for (const [name, owner] of laterNames) {
        const used = new RegExp(`(?<![\\w$.])${name}(?![\\w$])`).test(block.text);
        assert(!used, `${file}:${block.line} runs at load time and references ${name}, which is declared in ${owner} (loaded later) — the file would abort there`);
      }
    }
  }

  // Each launcher must open the door it says it opens. The web app grew a
  // second door and the offline launchers did not follow, so BENCH opened
  // under instructions written for STAGE.
  const launchers = {
    'HOLOSYN 실행.command': '/index.html"',
    'HOLOSYN 발표.command': '/index.html?stage=1"',
    'HOLOSYN 전시.command': '/index.html?viewer=1&exhibit=1"',
  };
  for (const [file, urlTail] of Object.entries(launchers)) {
    const script = await readFile(file, 'utf8');
    assert(script.includes(urlTail), `${file} should open ${urlTail}`);
    assert(script.includes('python3 -m http.server'), `${file} should serve this folder locally`);
  }

  for (const needle of appNeedles) {
    assert(appJs.includes(needle), `Missing app checkpoint: ${needle}`);
  }
  assert(appJs.includes(".glass-panel:not(.tutorial-card):not(.tutorial-prompt-content)"), 'Tutorial overlays must stay out of the shared tilt effect');
  assert(!appJs.includes('list.innerHTML = state.savedMeasurements.map'), 'Saved measurements must not render imported text through innerHTML');

  const publicBundles = {
    'index.html': html,
    'README.md': await readFile('README.md', 'utf8'),
    'DEMO_SCRIPT.md': await readFile('DEMO_SCRIPT.md', 'utf8'),
    'app.js': appJs,
    'scripts/holosyn-pro-managers.js': managerJs,
  };
  for (const [file, contents] of Object.entries(publicBundles)) {
    for (const needle of forbiddenPublicNeedles) {
      assert(!contents.includes(needle), `Public bundle leaks private/reference term "${needle}" in ${file}`);
    }
  }
  assert(!appJs.includes('function setTimelinePanelOpen'), 'Timeline functions should live in scripts/holosyn-timeline.js');
  assert(!appJs.includes('function handleRemoteTimeline'), 'Remote timeline handlers should live in scripts/holosyn-timeline.js');
  assert(!appJs.includes('const CollabManager'), 'CollabManager should live in scripts/holosyn-pro-managers.js');
  assert(!appJs.includes('const AiAssistantManager'), 'AiAssistantManager should live in scripts/holosyn-pro-managers.js');
  assert(!appJs.includes('const TutorialManager'), 'TutorialManager should live in scripts/holosyn-pro-managers.js');
  assert(!appJs.includes('initSpeechRecognition'), 'Stale speech recognition initializer reference found');
  // The split modules must stay split: app.js is the engine, not a catch-all.
  assert(!appCore.includes('const ArchiveDBManager'), 'ArchiveDBManager should live in scripts/holosyn-archive.js');
  assert(!appCore.includes('function saveCurrentToArchive'), 'Archive save should live in scripts/holosyn-archive.js');
  assert(!appCore.includes('function initStageTools'), 'Stage tools should live in scripts/holosyn-stage-tools.js');
  assert(!appCore.includes('function toggleStagePointer'), 'Live pointer should live in scripts/holosyn-stage-tools.js');
  assert(!appCore.includes('function setStageOnly'), 'Stage-only mode should live in scripts/holosyn-stage-only.js');
  assert(archiveJs.includes('const ArchiveDBManager'), 'holosyn-archive.js must define ArchiveDBManager');
  assert(stageToolsJs.includes('function initStageTools'), 'holosyn-stage-tools.js must define initStageTools');
  assert(stageOnlyJs.includes('function setStageOnly'), 'holosyn-stage-only.js must define setStageOnly');
  assert(!appCore.includes('function createAeroDroneGeometry'), 'Sample builders should live in scripts/holosyn-sample-models.js');
  assert(!appCore.includes('function exportPortableProjectBundle'), 'Portable project should live in scripts/holosyn-portable-project.js');
  assert(!appCore.includes('function buildClientBriefMarkdown'), 'Handoff docs should live in scripts/holosyn-handoff-docs.js');
  assert(!appCore.includes('function startBetaTestSession'), 'Beta session should live in scripts/holosyn-beta-ops.js');
  assert(sampleModelsJs.includes('function createForgeExoSuitGeometry'), 'holosyn-sample-models.js must define the exo suit');
  assert(portableJs.includes('function parseGltfExport'), 'holosyn-portable-project.js must define parseGltfExport');
  assert(handoffJs.includes('function buildDemoPackData'), 'holosyn-handoff-docs.js must define buildDemoPackData');
  assert(betaOpsJs.includes('function initBetaTestSession'), 'holosyn-beta-ops.js must define initBetaTestSession');
  assert(!appCore.includes('function initAudioEngine'), 'Audio should live in scripts/holosyn-audio.js');
  assert(!appCore.includes('function parseVoiceIntent'), 'Voice should live in scripts/holosyn-voice.js');
  assert(!appCore.includes('function initPyramidWebGL'), 'Pyramid should live in scripts/holosyn-pyramid.js');
  assert(audioJs.includes('function playSynthClick'), 'holosyn-audio.js must define playSynthClick');
  assert(voiceJs.includes('function initVoiceRecognition'), 'holosyn-voice.js must define initVoiceRecognition');
  assert(pyramidJs.includes('function renderPepperGhost'), 'holosyn-pyramid.js must define renderPepperGhost');
  assert(!appCore.includes('function buildShareUrl'), 'Share links should live in scripts/holosyn-share-links.js');
  assert(!appCore.includes('function savePresenterNote'), 'Presenter records should live in scripts/holosyn-presenter-records.js');
  assert(!appCore.includes('function exportSnapshotPNG'), 'Media exports should live in scripts/holosyn-media-exports.js');
  assert(shareLinksJs.includes('function applyShareState'), 'holosyn-share-links.js must define applyShareState');
  assert(recordsJs.includes('function persistSavedMeasurements'), 'holosyn-presenter-records.js must define persistSavedMeasurements');
  assert(mediaJs.includes('async function recordViewportClip'), 'holosyn-media-exports.js must define recordViewportClip');

  for (const needle of timelineNeedles) {
    assert(timelineJs.includes(needle), `Missing timeline checkpoint: ${needle}`);
  }
  assert(timelineJs.includes("panel.style.setProperty('transform', 'translateX(-50%) translateY(0)', 'important')"), 'Timeline panel open style sync is missing');
  assert(timelineJs.includes("panel.style.setProperty('transition', 'none', 'important')"), 'Timeline transition stabilizer is missing');
  assert(timelineJs.includes('panel.getBoundingClientRect()'), 'Timeline transition flush is missing');
  assert(!managerJs.includes('function handleRemoteTimeline'), 'Remote timeline handlers should live in scripts/holosyn-timeline.js');

  for (const needle of managerNeedles) {
    assert(managerJs.includes(needle), `Missing manager checkpoint: ${needle}`);
  }
  assert(!appJs.includes('typeof AIManager') && !managerJs.includes('typeof AIManager'), 'Stale AIManager reference found');
  assert(!appJs.includes('setupUI()'), 'Stale setupUI initializer reference found');
  const qrShareSection = appJs.slice(
    appJs.indexOf('function openQrShareModal'),
    appJs.indexOf('function tryBuildQr')
  );
  assert(!qrShareSection.includes('window.history.replaceState'), 'Opening the QR modal must not replace the Studio URL');

  for (const needle of cssNeedles) {
    assert(css.includes(needle), `Missing CSS checkpoint: ${needle}`);
  }
  assert(css.includes('Keep the dock clickable inside the three-column viewport'), 'Missing compact camera dock clickability fix');
  assert(css.includes('opacity: 1 !important'), 'Missing forced timeline panel open visibility fix');

  for (const file of ['app.js', 'scripts/holosyn-timeline.js', 'scripts/holosyn-pro-managers.js']) {
    const check = spawnSync('node', ['--check', file], {
      encoding: 'utf8',
    });
    assert(check.status === 0, check.stderr || check.stdout || `${file} syntax check failed`);
  }

  console.log('HOLOSYN smoke check passed.');
}

main().catch((error) => {
  console.error(`HOLOSYN smoke check failed: ${error.message}`);
  process.exit(1);
});
