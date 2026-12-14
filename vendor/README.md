# Bundled Runtime Assets

These files are stored locally so HOLOSYN can run from its localhost launcher
without an internet connection.

| Package | Version | Source path | License |
|---|---:|---|---|
| three.js and examples | r128 / 0.128.0 | `vendor/three` | MIT |
| Lucide | 1.27.0 | `vendor/lucide` | ISC |
| PeerJS | 1.4.7 | `vendor/peerjs` | MIT |
| qrcode-generator | 1.4.4 | `vendor/qrcode` | MIT |
| MediaPipe Tasks Vision (hand landmarker) | 1.4.0 + hand_landmarker float16 v1 | `vendor/mediapipe` | Apache-2.0 |
| Inter | v20 files | `vendor/fonts` | SIL OFL 1.1 |
| Outfit | v15 files | `vendor/fonts` | SIL OFL 1.1 |
| Share Tech Mono | v16 file | `vendor/fonts` | SIL OFL 1.1 |

License texts are in `vendor/licenses`. PeerJS is bundled so the interface can
load offline, but real-time collaboration still requires network connectivity
to its signaling and peer endpoints.

MediaPipe is loaded only when Hand Link is switched on. `vision_bundle.js` is the
package's `vision_bundle.mjs` with the source-map line removed; only the wasm
files its loader asks for (`vision_wasm_internal.*`) are kept. The model is
Google's published `hand_landmarker.task` (float16, version 1). Its license and
NOTICE are in `vendor/licenses/mediapipe-*.txt`.
