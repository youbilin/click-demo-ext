# Third-party notices

`ai-router/edge-gec.mjs` is an adaptation of the Edge read-aloud token algorithm in
[`rany2/edge-tts`](https://github.com/rany2/edge-tts), copyright rany <rany@riseup.net>,
under LGPL version 3. Its source remains a separate, replaceable JavaScript module.
The upstream license is included in `licenses/edge-tts-LICENSE.txt`.

The rest of this repository retains its existing MIT license. Installed Engine
dependencies carry their own licenses; see their package directories.
# MODNet portrait segmentation

Optional model: Xenova/MODNet, Apache-2.0, pinned revision `fa2fa546052fba4c08921230a26cc69a333fca12`.
Upstream: https://github.com/ZHKKKe/MODNet and https://huggingface.co/Xenova/modnet.
The model is downloaded only on request, verified against its published LFS SHA-256, and stored outside project exports.

## SenseVoice and sherpa-onnx

The native `sherpa-onnx-node` dependency is provided by k2-fsa/sherpa-onnx under Apache-2.0.
The optional SenseVoice int8 model is from Alibaba/FunAudioLLM, Apache-2.0, distributed by sherpa-onnx as the 2025-09-09 archive.
Upstreams: https://github.com/k2-fsa/sherpa-onnx and https://github.com/FunAudioLLM/SenseVoice.
The download uses a pinned archive SHA-256 and caches models outside project exports.
