# Slopfab compatibility

## Bundled SlopFab c9cbaeea (API 1.58.0)

Windows and Linux use SlopFab commit
`c9cbaeea305e717f655c5b749c84ba4c20106cff`, 209 commits after v0.3.1,
with CUDA, Vulkan and embedded tokenizers enabled and FFmpeg disabled.
Worker protocol 43 transfers saved H3 Takes for soundtrack edits as well as saved compositions for music edits. Linux retains Ubuntu 22.04
compatibility (glibc requirements at most 2.35).

ImageSR export uses the planar RGB interface in SlopFab API 1.58. Slopus
submits up to five frames per batch and restores image alpha after resizing.

Video generation uses `slopfab_request_set_audio_refinement(request, steps, 0.08, 1)`
for an optional second pass of 1–64 steps on generated H3 audio. Zero disables
refinement. Older projects start at zero because their audio steps controlled
the original sampling schedule.

The Generate menu also operates on completed H3 Takes. The Slopus CMake
extension builds a DLL-local generation runner that enters SlopFab’s audio
pass directly when `slopus_request_audio_upscale_v1` supplies a saved archive.
Audio Upscale uses 2 or 8 steps at strength 0.08. Regenerate Audio uses 8
steps at strength 1 with a fresh seed. Both use the selected base checkpoint
without video adapters and write a separate Take with unchanged video latents.

Drama 3 uses the desktop GPU backend for reference encoding, synthesis and decoding.
To rebuild the bundled runtime, configure SlopFab with both GPU backends, the C API and
`-DCMAKE_PROJECT_slopfab_INCLUDE=<absolute path to Slopus>/native/speech.cmake`.
The extension links SlopFab's Drama 3 prompt builder and Vulkan sources into
`slopfab_c` and exports the synchronous `slopus_speech_v2` bridge. The webview
decodes voice clips and sends mono 44.1 kHz PCM and paired transcripts.
MiniMax H3 speech uses the same local runtime. The extension exports
`slopus_request_h3_speech_v1` to select WAV delivery before plan resolution.
SlopFab returns 32 kHz stereo samples through its normal C API and skips video
decoding. Ref2VA voice conditioning pairs the audio with a blank 64x64 image
because the model requires visual context. This needs the video VAE encoder.
Slopus saves the resulting WAV alongside generated songs. LAN workers keep
their existing protocol and do not accept speech jobs.

Audio export reads the mastering templates from the bundled SlopFab audio library.
It analyzes and processes the selected song locally at 48 kHz. Playback and
export share the temporary WAV while the project keeps its original audio.

ACE Music Flash reuses projection inputs and softmax values during token
decoding. On CUDA, Ideogram keeps text conditioning on the GPU. Ideogram,
Fibo and Krea stream single-pass Qwen layers through two GPU buffers.
MOSS retains layers for reuse with negative prompts.

For MiniMax H3 generation on CUDA, Qwen streams decoder layers through two
GPU buffers and skips the pinned layer cache. A single reference image uses
the same strategy for vision layers. Multiple images and video references
can reuse vision weights across passes. Sessions can still reuse completed
prompt embeddings.

SlopFab's unit, C API and embedded tokenizer suites passed on both platforms.
The Windows Vulkan DirectStorage test also passed. On Windows, both ACE
Music Flash and YuE2 composed ABC without audio and rendered the saved score
in a separate GPU request.

## Music composition and rendering

Single-model jobs keep the existing one-pass path. When a song specifies a
second template, the worker or desktop uses `slopfab_request_set_music_dump`
in compose-only mode and loads the result into a new request with
`slopfab_request_set_music_composition`. This preserves the saved seed and
actual duration. The composition contains readable lyrics and stays in a
temporary directory on the machine running the job. Slopus removes it after
the renderer takes its snapshot. Slopus saves the finished audio and, when available,
the composer's ABC score for playback preview.

For songs composed and rendered with the same ACE Music Flash or YuE2 template,
Slopus saves a full composition in `latents/music-<id>.safetensors` alongside
the project audio. This archive can contain readable lyrics. **Extend** sends
the archive, a new seed and `retake_at` to SlopFab. The model rounds down to
80 ms for ACE or 40 ms for YuE2 and crossfades into the new ending. Slopus
retains the original WAV samples up to the selected time. For older songs
without an archive, Slopus first rebuilds the codes using the saved settings
and original seed. Results may differ if the checkpoint or backend changed.

YuE2 scores
are decoded using the composer's embedded vocabulary. New variations inherit
the score saved with the original render. An edited score replaces that input
in the draft.

**Generate ABC** runs the composer with planning enabled and an empty input
score. The worker extracts the ABC, deletes the temporary archive and returns
an `abcReady` event without audio. Slopus saves the score in the draft's
settings. **Generate** sends any saved score directly to ACE Music Flash or
YuE2. These paths also work on the local machine.

The Windows CUDA smoke test generated 48 kHz stereo in both directions
with the ACE Music Flash and YuE2 INT8 ConvRot checkpoints. YuE2 composition
with ACE rendering is experimental in SlopFab. MiniMax Music3 uses a separate
composition format and always renders with its own template.

## MiniMax H3 reference caching

Slopus enables `referenceCache` by default for new and existing MiniMax H3
generators. Under **Performance**, turn off **Enable reference caching** to
disable it for a generator. The preference travels with each worker request.
Workers need the updated Slopus build and SlopFab API 1.55 to use it.

On CUDA, SlopFab can reuse reference calculations between denoising steps
within a single job. Large video references benefit most. Reuse is approximate
and can change image and audio details. The cache uses host RAM and can spill
to disk. Jobs with fewer than three evaluations or fewer than 448 packed
conditioning rows bypass caching. Vulkan, exact or compressed attention,
block residual caching and runtimes without `slopfab_request_set_reference_cache`
use the regular sampling path.

## DirectStorage on Windows

On Windows x64, SlopFab automatically tries DirectStorage for eligible
file-backed safetensors checkpoints larger than 64 MiB. Slopus and LAN
workers use the same loading paths.

When generation starts on Windows, Slopus keeps that SlopFab DLL loaded
until the process exits. This avoids a DirectStorage shutdown hang when
the last reference video or generation releases the library. Restart the
app or worker to replace a DLL used for generation.

- H3 diffusion weights use DirectStorage on CUDA and Vulkan. MOSS and Fibo
  diffusion weights use it on Vulkan.
- H3 Qwen3-VL text encoding supports INT8 ConvRot and NVFP4 decoder layers.
  CUDA generation streams them through two alternating buffers. Vulkan
  loads eligible projections and large NVFP4 block scales.
- Single-pass Qwen encoders for H3, ClipProj, Ideogram, Fibo and Krea use
  staged uploads by default on CUDA. Set `SLOPFAB_DIRECTSTORAGE=1` to request
  DirectStorage for eligible weights. MOSS retains automatic selection.
  Vulkan can still load eligible Qwen projections through DirectStorage.

SlopFab reuses a verified file handle for reads from the same mapping.
Windows can also read checkpoint ranges directly into pinned staging buffers.
For single-pass CUDA uploads, the Windows build splits reads of 4 MiB or
larger across up to four file handles. Failed reads fall back to the
corresponding range in the mapped file.
Converted tensors, merged adapters and offloaded diffusion blocks still use
staged uploads. If the driver or runtime lacks support or a read fails,
SlopFab falls back to staged uploads.

SlopFab embeds Microsoft DirectStorage 1.4.0 in `slopfab.dll`. On the
first eligible upload it extracts `dstorage.dll` and `dstoragecore.dll` to
`%LOCALAPPDATA%\slopfab\directstorage\<hash>\`. Each process verifies the
cached DLLs against the embedded bytes and repairs missing or damaged files.
If the cache is unwritable, SlopFab can still use staged uploads.

The Windows app and worker packages also retain the matching DLLs, SDK
license and third-party notices listed in `src-tauri/tauri.windows.conf.json`.
The worker update installer expects these files in the ZIP. When updating
SlopFab, check that the packaged pair still matches the embedded runtime.

Set `SLOPFAB_PROFILE=1` before starting the process that runs generation
to log transfer counts and fallback reasons. Set `SLOPFAB_DIRECTSTORAGE=0`
to use staged uploads for comparison. No checkpoint conversion is required.

On an RTX 5090, SlopFab's `tests/test_direct_storage_text.py` produced
byte-identical H3 Qwen3-VL 32B NVFP4 embeddings with staged uploads,
DirectStorage and forced fallback within each mode tested (CUDA streaming,
CUDA resident and Vulkan). MOSS generation passed pixel and cancellation
checks with the Windows worker DLL on CUDA and the desktop DLL on Vulkan.
DirectStorage loaded 200 CUDA text weight ranges and 1,044 Vulkan weight
ranges. The extracted DLLs matched the packaged pair.

## ACE Music Flash

ACE uses CUDA or Vulkan and a single INT8 ConvRot transformer bundle. Its 16 midpoint
steps run 32 flow evaluations. It accepts full or disabled ABC planning and
produces 48 kHz stereo audio. Duration sets an upper bound.

With the INT8 ConvRot checkpoint on an RTX 5090, both builds generated
two seconds of stereo audio at 16 steps. Windows used full planning.
Linux under WSL used planning off. Both passed the progress, cancellation
and same-seed audio checks. The 6 GB download threshold was tested with
simulated GPU capacities.

## Ideogram 4.6 (experimental)

This runtime includes batched wide attention, reused text/reference conditioning
and position tables, recycled temporary buffers, chunked feed-forward activations,
GPU indicator broadcasting and token-aware residency estimates to reduce repeated
work and memory overhead.

The latest runtime corrects Ideogram's reference positions, edit chat formatting,
float32 position arithmetic and sampling schedule to follow the official 4.6 dev
source. CUDA keeps GEMM partial reductions in FP32 and uses fused attention for
256-wide heads. MiniMax H3 Image masked edits also retain their reference geometry.

Ideogram edits now enable the runtime's default snapback: when the output matches
the source dimensions, unchanged regions are restored from the edit source or
first reference. Explicit masks are composited afterward, preserving pixels
outside the selection. Other model families retain snapback disabled by default;
native inverted-mask outpainting and video are excluded. Restart Slopus and
update worker runtimes to use it.

Ideogram supports **Zoom** through explicit border masks: the outer canvas minus
the preserved source rectangle. Extension uses full-strength generation; a box
contained within the source refines the crop at strength 0.65. The final canvas is
validated against Ideogram's size and aspect limits. H3 inverted-mask conditioning,
Langevin refinement and blend-overlap controls are not used.

**Character sheet** generates the selected close-up, front, side and back views
as separate JSON-caption requests. Each uses the source for identity; when the
front view is enabled, it generates first and becomes the outfit reference for
the other views. Heights of 512, 1024, 1536 and 2048 pixels are supported.

Both templates explicitly disable snapback so blank borders and earlier poses
are not restored over the requested changes. Zoom's explicit mask still preserves
the source rectangle exactly. Ordinary image editing keeps the runtime default.
Worker protocol 37 retains the snapback override introduced in protocol 36.

Windows C API tests with the packed checkpoints passed on an RTX 5090 using
W4A8 on CUDA and W6A8 on Vulkan. Both four-step masked edits produced finite
pixels, preserved every pixel outside the mask and passed cancellation checks.

The template tests cover JSON prompts, all four character views and size
presets, queue submission, saved templates and reopening. The native tests
cover CUDA and Vulkan planning for generation, references and masked edits.
The optional CUDA integration test generates a source image, extends borders,
checks source pixel preservation, refines a crop and generates front and back
reference views at 12 steps.

The `ideogram4.6` family uses Flash attention, 12 Euler updates by default,
Qwen3-VL-8B-Instruct floating-point or INT8 ConvRot text weights and the FLUX.2 image VAE.
CUDA and Vulkan accept BF16, INT8 ConvRot and mixed W4A8 or W6A8 transformers.
The tokenizer is embedded; H3's shared 32B encoder is not substituted.
Vulkan uses portable arithmetic. Custom update counts remain available.

Image scenes compile to the inherited Ideogram caption schema:
`high_level_description`, optional `style_description`, and
`compositional_deconstruction` with `background` and `elements`. The compiler
preserves the photo/art field ordering, converts placement boxes to
`[y_min,x_min,y_max,x_max]`, writes uppercase palettes and keeps literal Unicode
lettering. Complete JSON captions in the root description are preserved;
reference chips inside string values are resolved before JSON serialization.
Separate composition/style controls must be cleared when pasting a complete
caption. No external prompt-expansion service is called.

Generation and each edit support up to nine cited pictures within the model's
shared reference token budget. The Slopus CMake extension supplies the current
edit source as image 1, followed by the cited pictures in prompt order starting
at image 2. New images start numbering at image 1. Edits with cited pictures
compile to Ideogram's `instruction_caption` schema unless the author supplies
a complete JSON caption. Whole-image, rectangle, lasso and Zoom edits retain
native strength and mask handling. Use the updated runtime on both the
desktop and any LAN workers.

Small edit crops are padded to the minimum 256-pixel canvas while
preserving selection coordinates and merging only selected pixels. Output sides
must be multiples of 16 in 256–8192, with at most 4096 × 4096 pixels and a 6:1
aspect ratio. CFG, negative prompts, LoRAs, H3 effects, previews, latent features
and native inverted-mask outpainting are unavailable for this family; Zoom uses
the explicit-mask workflow described above.

SlopFab remains experimental. Its schedule, reference conditioning, transformer
equations and latent statistics now follow the official 4.6 source, but inference
is not bit-identical: RNG, VAE precision, image sizing/resampling, text limits and
weight-loading support still differ from the Python pipeline.

The initial integration at `8d219df` was validated with caption and submission tests, native planning on both
backends, runtime C API/tokenizer suites, and a real-weight CUDA render at
512 × 512 in 12 updates followed by a four-update masked edit with exact
preservation outside the selection.

## H3 updates after 0.2.0 (API 1.54.0)

Windows and Linux runtimes use SlopFab commit
`65d16af80e60dc3add68ef0e09de5e60f1987d0e`, with CUDA and Vulkan enabled
and FFmpeg disabled. Linux is built with GCC 11 and CUDA 13.3 inside Ubuntu
22.04 and passes the glibc 2.35 requirement check. Both builds pass the C API
and embedded-tokenizer suites. The update also accepts unversioned W4A8 metadata.

The **Hybrid DMAD-PDMD** template offers the upstream download catalog's INT8
and W6A8_G32 transformers. It uses eight Euler updates and the runtime's
12/3 video/audio sigma shifts. Its distillation adapters are already fused;
the template does not add DMAD or PDMD again. Ordinary H3 reference features
remain available.

**pi-H3 2-Step DWD** and **pi-H3 4-Step DWD** use a standard FL2VA base and
exactly one strength-1 adapter from [Lakonik/pi-H3](https://huggingface.co/Lakonik/pi-H3):

- [Two-step INT8 ConvRot adapter](https://huggingface.co/Lakonik/pi-H3/resolve/main/pi_h3_2step_dwd_adapter_int8_convrot.safetensors)
- [Four-step INT8 ConvRot adapter](https://huggingface.co/Lakonik/pi-H3/resolve/main/pi_h3_4step_dwd_adapter_int8_convrot.safetensors)

The adapters supply their trained Euler grids and 12/3 shifts. Prompt and
First & Last Frame scenes are supported. DWD produces output pixels directly;
the video VAE is needed only to encode endpoint images. Audio still uses the
H3 audio VAE. The integration disables VAE previews and does not create or
record reusable latent archives. Continuation, Single Shot, latent upscaling,
generation effects, multimedia references and adapter stacking are rejected.

**Viggle Remake is the newer replacement for Viggle Animate.** Its
**Swap/Edit** generators use the published merged INT8 transformers without
additional LoRAs. Remake scenes select one source video and one to four painted
images. Prompts retain the normal H3 sections with a retention-analysis section
inserted before the detailed description. The default is six Euler updates;
other counts use the runtime's uniform grid with shifts 12/3. Source audio is
retained through the audio VAE when enabled on the video reference. Pins are
zero-based output/source frames, one per picture in the displayed order. The
default release threshold is video sigma 0.9; zero retains pins throughout.
The source must cover the aligned 90–345-frame generation window.

First & Last Frame scenes pass image indices through worker uploads, then call
the native start/end-anchor setters. An image used at both endpoints is uploaded
once and attached to both roles. These guides influence the generated endpoints;
they do not copy source pixels into output frames.

New template modes count steps as updates. Existing H3 templates keep their
legacy grid-point conversion. Catalog migration adds the five templates once,
preserves customized settings, and respects later removals. Portable `.slop`
templates preserve the new modes and adapter URLs. Worker protocol 34 prevents
older workers from silently ignoring anchors, pins or the new step semantics.

Native integration tests cover both backends' endpoint requests, Remake pins
with six/custom steps, request validation and worker serialization. Frontend
tests cover downloads, migration, prompt structure, pin persistence and endpoint
mapping. These checks do not constitute full model-weight rendering validation.

Validation: the production frontend build passes, as do 263 Windows app tests,
202 Windows core tests and 201 Linux core tests (platform-specific counts differ).
The focused frontend tests include Remake pin authoring and pi-H3 saving without
latent archives. A controlled rerun of the broader suite's failing files matches
the same 16 failures on Slopus 0.4.2; no additional failures remain in those files.

## MiniMax H3 Image (SlopFab 0.2.0, API 1.52.0)

The bundled Windows and Linux runtimes use SlopFab commit
`c84f285` with CUDA and Vulkan enabled and FFmpeg disabled.
The **MiniMax H3 Image** template selects `h3_image`, Flash attention and the
fixed six-update Euler grid. Vulkan uses portable arithmetic. Its download
catalog uses [Comfy-Org/MiniMax-H3-Image](https://huggingface.co/Comfy-Org/MiniMax-H3-Image):
BF16, INT8 ConvRot and W4A8 transformers, Qwen3-VL-32B INT8 or NVFP4 text
encoders, and the FP16 image VAE. The repository's optional Qwen3.5 prompt
enhancer is not an inference text encoder and is not offered by this template.

MiniMax H3 Image and H3 video use the same shared text encoder and tokenizer
selection. Existing encoder downloads are reused, and changing the selection
updates both model families, including LAN submissions. Removing image model
weights retains the shared encoder. Previously separate image encoder files
and variants migrate once into the shared Text Encoders library without
changing its selected default. The image VAE remains specific to the image model.

Plain image prompts support up to 16 ordered pictures, including the implicit
source for edits and Zoom. Masked editing uses strength 1; outpainting disables
Langevin refinement and uses a nine-pixel blend overlap. Video/audio, LoRAs,
refmods, generation effects, CFG, negative prompts, H3 previews and saved latent
features are disabled for this family. Existing installations receive the
template once; removing it is respected.

The updated runtime raises the image canvas ceiling to 20,971,520 pixels
(20 Mi-pixels), accepting 5120×4096, 4096×5120 and 4480×4480. Dimensions must
remain multiples of 32. Native integration tests check the new boundary on
CUDA and Vulkan and reject 5120×4128. This update preserves API 1.52.0 and the
existing worker protocol.

The new runtime counts H3 video steps as updates rather than grid points.
Slopus translates its existing H3 video and audio counts before submission,
preserving saved schedules, LoRA recipes and Single Shot anchoring. Image-only
families retain their update counts. LAN protocol 33 requires updated workers
for the image family and the runtime compatibility adjustment.

Validation: 378 focused frontend tests, the production frontend build, workspace
Rust compilation and the full native core suites pass on Windows and Linux.
Both runtime builds pass C API and embedded-tokenizer tests. The Linux library
is built in Ubuntu 22.04 with GCC 11 and CUDA 13.3; its ELF requirements pass
the glibc 2.35 ceiling check. The broader frontend suite has 17 unrelated failures
also reproduced at the previous commit. Full model-weight rendering was not
run as part of this integration.

## Bundled runtime (API 1.48.0)

Windows and Linux runtimes use SlopFab commit `54362786a76e7530f7216dfeca130835a8f298f3`
from `D:\Projects\slopfab`, with CUDA and Vulkan enabled and FFmpeg disabled.
This update keeps Keystone and delayed Capstone context inside sampling: the
original front latent is restored before output, and Capstone adds one clean
video latent only during model calls. It does not replace generated end frames
or add hidden tail frames. Single Shot with Context video uses the two-minute
anchored experiment's fully locked 22-frame overlap. The complete previous
video/audio archive is retained; no previously generated tail is replaced.
TAEH3 now also decodes single-frame MiniMax image previews on CUDA and Vulkan.
Video previews autoplay and loop inside the existing shot card player; image
previews update the image canvas and thumbnail. Both use the generation previews
setting and require the optional TAEH3 weights. Saved-latent upscaling remains supported.

LAN protocol is 31 so workers use the same fully locked overlap, portable LCS Drift calibration, Keystone conditioning, image crop
merging, Single Shot Tone and overlap behavior. Single Shot automatically shortens its preferred four-update
Capstone delay when the resolved video schedule is shorter, without changing the
LoRA recipe. Restart Slopus and update workers to load the new runtime.

Both platform builds pass C API and embedded-tokenizer checks. Slopus core tests
pass against the Windows DLL. Single-frame TAEH3 decoding matches the upstream
causal first-frame reference exactly on CUDA and Vulkan. Linux retains the Fibo text-renderer linker
workaround documented below.

## Single Shot

The bundled runtime includes the Keystone conditioning correction from SlopFab
`89e1cca`. With Context video selected, the original context's first latent slice
now guides both the locked target overlap and its visual conditioning at the
same position. Previously the guide retained the advancing video's slice,
contradicting the original anchor and weakening its influence early in sampling.
The correction applies to CUDA and Vulkan and is intended to reduce appearance
degradation across continuations. It requires no new C API calls. Context-video
generation snapshots record the corrected guide so older takes can be regenerated;
existing saved media and latents are not modified.

Validation for this update includes SlopFab's host continuation tests, C API and
embedded-tokenizer checks on Windows and Linux, and Slopus core and frontend
tests. The bundled Windows DLL also passes the real-weight Keystone smoke test
on CUDA and Vulkan, using Slopus's portable arithmetic policy for Vulkan. These
small synthetic-prompt runs verify early anchor influence, source preservation
and retained/file parity; they are not a visual quality benchmark.

With Context video selected, Single Shot continues from Previous video's saved
latents while using the sequence's first video as its persistent Keystone and
Capstone source. It runs one generation pass. The last 22 frames of Previous
video form the overlap and all remain locked. Native joining discards the
sampled overlap and appends only newly generated frames, preserving the complete
previous video/audio prefix and restoring the real front latent after Keystone
sampling. Previous video must contain at least 22 frames and both sources need
matching latent geometry.
Scene duration continues to mean newly added timeline frames; the sampling window
includes the 22-frame overlap. Cumulative audio boundaries avoid rounding drift.

### Two-minute experiment audit

Compared against SlopFab commit `94fcedc`, `docs/lcs_drift_4way.md`,
`tools/lcs_long_run.py`, and the recorded
`output/lcs-drift-120s-anchors/manifest.json` / `validation.json` in
`D:/Projects/slopfab`. The successful anchors-only arm starts from 73 frames,
adds 42 extensions of 68 frames, and exports the first 2,880 frames of the
2,929-frame joined archive at 24 fps.

The prior Slopus integration used SlopFab's separate Long Context recipe:
39-frame overlap, 22 held frames and 17 regenerated frames. That was **not** the
recipe used in this experiment. New context-video requests instead attach the
previous archive with overlap 22, explicitly lock video/audio, set regenerated
frames to zero, and attach the unchanged original archive with Capstone enabled.
No ending-first pass, repeated-source middle initialization or MotionCache is
used. Updated fingerprints distinguish these requests from existing takes;
existing saved media is not rewritten. Protocol 31 rejects older workers that
would override this overlap with the former recipe.

The experiment used Singularity Ref2VA v1.3 INT8, the original cached prompt
embedding, 384x384, CUDA, Flash2, 25 Euler grid points (24 updates), no LoRA or
LCS in its anchors-only arm, and seeds 424243–424284. Those remain generator /
scene choices in Slopus, not forced Single Shot defaults. Capstone uses four
video updates of delay when the schedule permits; the existing short-schedule
compatibility path reduces it when there are fewer than five video updates.
Such short schedules do not reproduce the experiment's delay.

The bundled runtime's anchoring implementation is unchanged between its pinned
commit and the experiment; the intervening production changes add optional LCS
output stability controls, which the anchors-only arm does not use. No runtime
binary replacement is needed for this correction.

The regression check independently constructs the experiment's native request
and compares its complete plan description with Slopus planning and execution
configuration on CUDA and Vulkan, at the first, second and 42nd handoffs. It
checks 22-frame locking, delay four, 24 evaluations, no overlap replacement,
unchanged source files, and the 2,929-frame endpoint. Small spatial fixtures
keep this check independent of model weights; it verifies request parity, not
a repeated two-minute visual quality benchmark.

Without Context video, Single Shot has one reference-aware prompt, an optional
ending prompt and an optional previous scene of any type with saved video latents. Its full clip's
ending context guides the new beginning. An empty ending prompt uses the main prompt.
Both stages share the same ordered reference bindings, generator settings and
seed. Generate all orders starting scenes before their dependents and rejects
cycles. Queued prompts remain captured while source latents resolve after the
starting scene finishes.

The worker prepares a 22-frame ending in a temporary latent archive. With a
starting scene, the ending pass continues from its final 22 frames of video and
audio latents with locked overlap, then crops the generated tail to 22 frames.
This conditions both passes on the source instead of forcing a transition to an
independently generated ending. Without a starting scene, the ending is generated
directly. The worker releases its decoded buffers, then attaches the ending with
`slopfab_request_set_end_anchor_file`. The full generation uses the requested
scene duration minus those 22 frames as its lead-in or gap. An optional starting
archive contributes its ending context; both boundaries are locked. MotionCache
is disabled for the anchored pass. The native frame stride still determines the
final duration; Single Shot requires at least two seconds.

Only the final joined output and latents enter scene history. Timeline ranges
identify each scene's own portion, retaining the shared decode at joins.
Temporary endings are removed on success, failure and cancellation. Starting
scenes must use compatible original latent resolutions. Protocol 24 also requires
workers to support saved-latent upscale requests.

For ending-first Single Shot (without Context video), Tone is omitted from the
temporary ending. The full pass sends `tone_after_denoise` with its native LCS
settings: contrast, brightness, saturation and temperature are applied once to
the assembled new main clip and ending, before saving latents and decoding.
Previously retained source frames are excluded. Region masks apply to both
parts identically. Step limits affect the remaining sampling effects; they do
not limit this final Tone adjustment. Sampling previews omit the final Tone pass.
Context-video Single Shot and other generation types retain their existing
sampling effects. Existing takes require regeneration; this change does not
remove effects already baked into previous/context source archives.

Single Shot disables `slopfab_request_set_continuation_source_init` in both
passes: repeating the final source latent slice across the new interval can
freeze the middle. Only the starting and ending contexts are fixed; new video
and audio start from fresh noise. The former Continuation strength control is
removed. Saved values remain readable in drafts/takes but do not affect new
requests; native planning and execution also ignore queued source-noise values
for Single Shot. Old generation fingerprints differ, allowing regeneration.

Checks cover prompt/reference compilation, persistence, dependency ordering,
queue snapshots, cancellation, temporary cleanup and native anchored planning.

## Music (API 1.38)

Bundled Windows and Linux runtimes support YuE2 and MiniMax Music3 on CUDA and
Vulkan, with FFmpeg disabled. LAN protocol 18 carries music settings and
audio-only results. Update workers alongside the app.

Music requests use `slopfab_request_set_music_settings` with style in the prompt,
model-specific controls and portable Vulkan arithmetic. They bypass H3 video
settings. Stereo samples are saved as 24-bit PCM WAV in `media/generated` and
appear in Music and timeline media. Song settings persist in `musicSongs`.

## Generation effects (API 1.31)

Scene and image root inspectors provide **Effects > Add effect** for native
LCS color steering, tone, experimental LCS Drift and sharpness, and self/smooth color
stabilization. Cards support bypass, reset and removal. A shared inclusive
step interval (zero-based) and optional percentage rectangle apply to all
active cards; the rectangle can be inverted. Neutral and bypassed controls
are omitted from generation requests and video render fingerprints.

Effects are saved with scenes, image drafts and generation snapshots. The
native core validates ranges and model capabilities before generation. The
shared model catalog enables LCS for MiniMax H3 and disables it for MOSS and Fibo.
These are sampling effects, separate from timeline postprocessing. They use
SlopFab's native implementation of the approach described by
[ComfyUI-LCS](https://github.com/facok/ComfyUI-LCS), without running ComfyUI.

The first active request calibrates its VAE automatically using 64 colors at
256 pixels. Calibration runs on the generation worker, reports progress and
honors cancellation. Completed archives are cached under `lcs` beside the
host's diagnostic log, keyed by full VAE SHA-256, calibration format and
parameters. Full-file fingerprints are cached in both Slopus and SlopFab for
the app/worker session. Each reuse checks file identity, size, modification and
filesystem change times, so edits and replacements trigger fresh verification.
The first use after a restart verifies the VAE again but reuses its saved
calibration. Cached checks do not show calibration progress. Slopus retains the
LCS library cache between isolated jobs while still releasing idle GPU model
buffers. Corrupt archives are regenerated. Planning never calibrates or
runs inference. The generation request snapshots the archive before sampling;
region masks use fractional coverage of the resolved latent patch grid.

LAN worker protocol 31 carries the portable controls and fitted drift archive and prevents older
workers from silently dropping them. Each worker calibrates and caches its
own VAE. Update workers alongside the desktop app. A runtime missing the LCS
exports reports an explicit upgrade error.

The original LCS integration used SlopFab commit `274ce2e` (API 1.31.0)
with FFmpeg disabled. Windows and Linux C API and embedded-tokenizer checks
pass, including the previously failing malformed LCS settings checks. Slopus
checks cover UI authoring, project persistence, request snapshots, worker
serialization, mask validation, calibration cancellation and callback panic
containment through the bundled DLL. Full generation and visual LCS quality
with model weights were not evaluated in this integration.

### LCS Drift

The LCS Drift card exposes independent highlight strength (0–1), highlight
threshold (0–2), learned drift strength (0–1), and maximum correction (0–10 raw
VAE units). It defaults to highlight strength 0.5 and threshold 0.8; learned
correction defaults to zero. Highlight compression uses the automatic VAE
calibration and needs no imported file. Both effects run during sampling,
including Single Shot, and honor the shared step range and region mask.

Learned correction requires **Import drift calibration**: a SlopFab v1 LCS
`.safetensors` archive fitted from early and late latent generations, containing
`drift_direction` and `drift_reference`. SlopFab's `tools/lcs_drift.py fit` produces
this archive. Slopus validates its size, tensor shapes, finite values, unit
direction and color orthogonality, then embeds the complete small archive as
base64 in the scene. It survives save/load, Take snapshots and worker transfer;
there is no dependency on the importing machine's file path. Importing does not
enable learned correction until its strength is increased. Removing the file
resets learned strength to zero. Bypassed and neutral effects do no work.

For active learned correction, the worker attaches the imported calibration
instead of the automatic cache. SlopFab validates its full contents and checks
the VAE SHA-256 before sampling. All active LCS cards use that archive, so include
its sharpness calibration if also using Sharpness. The correction is specific
to the fitted scene/checkpoint and VAE; its quality is experimental, and Slopus
does not automatically fit a direction or choose an optimal step interval.
The upstream drift experiment documents the fitting workflow and measured limits.

The updated Windows and Linux bundles pass 23,119 native LCS checks each, plus
C API and tokenizer tests. Slopus tests exercise controls, portable archive
validation, persistence, fingerprints, worker serialization and native attachment.

## Local edits on larger images

When an image editor's selected resolution is smaller than its source, rectangle
and lasso bounding boxes are limited to that resolution in original-image pixels.
The saved image retains its original dimensions. Each edit uses a target-sized
crop around its selection; the native sequence merges its result into the
original canvas before preparing the next crop. Pixels outside the rectangle or
lasso, including holes and transparency, remain unchanged. Rectangle feathering
blends inward once, even when the selection fills the crop. Edited results use PNG.

The optional `imageEdit.regionSize` carries the target width and height to local
generation and LAN workers. `canvasWidth`, `canvasHeight`, edit boxes and lasso
points continue to describe the original image. Planning and execution prepare
the same crop. Original files are never resized or overwritten for these jobs.
Protocol 28 prevents older workers from silently processing the full canvas.

Whole-image prompts still affect the full image: they run at the selected target
resolution and are resized back into the original canvas before local edits.
Crop previews are withheld so they cannot replace the full-image editor preview.

## Krea 2 image generation

Bundled Windows and Linux runtimes include Krea 2 on CUDA and Vulkan. Krea uses
the `krea2` model family, Flash attention, embedded Qwen tokenizer, text encoder
and image VAE slots. Vulkan requests explicitly select portable arithmetic.
The app exposes text-to-image controls and rejects editing, image references,
video, audio and H3-only conditioning before submitting requests.

Turbo uses 8 steps and CFG 0. Raw carries `kreaVariant: "raw"` in the template
and provider settings, defaults to 52 steps and CFG 3.5, and computes
`exp(0.5 + (image_tokens - 256) * 0.65 / (6400 - 256))`, where
`image_tokens = (width / 16) * (height / 16)`, unless an image sigma shift is
supplied. Krea guidance calls pass no unconditional skip layers; MOSS retains
its layer-22 setting. Krea prompts use plain image descriptions.

Validation covers native request planning for both recipes on CUDA and Vulkan,
frontend routing and controls, download limits, template migration and portable
recipe serialization. Full model inference was not run for this integration.

## MOSS image generation (API 1.30+)

The bundled Windows and Linux libraries expose SlopFab API 1.40.0, including
the MOSS model-family setter introduced in 1.30. Both builds disable FFmpeg.
MOSS uses CUDA/Flash attention, the image VAE slot, and a separate Qwen3.5
tokenizer file. It returns one RGB frame through the existing image save path.
Older workers report an explicit runtime-upgrade error for MOSS requests.

The shared model catalog declares CFG support and its default per model
(`cfg: null` for H3, `cfg: { "default": 3 }` for MOSS). The image inspector
shows CFG before Seed only for supported models. Image drafts and snapshots
store separate values in `cfgScales`, keyed by model ID; switching models
preserves these values. The queued request carries the selected `guidanceScale`,
including an explicitly captured default. Native validation rejects unsupported
models, negative/non-finite values and values outside the float32 range.

Slopus calls API 1.30's `slopfab_request_set_image_guidance` for planning and
generation, passing the image's saved negative prompt and preserving skip layer 22. CFG 1
uses only the positive branch. Worker protocol 11 prevents an older worker
from ignoring CFG. Tests verify the value in the bundled runtime's plan,
project persistence, queue isolation and saved output settings.

No full MOSS inference with model weights was run for this integration.

## Zoom boundary correction (1.28.2)

The earlier Windows and Linux runtimes used SlopFab commit `8fe7da0` (1.28.2),
built with `SLOPFAB_WITH_FFMPEG=OFF`. Outpaint VAE preparation extends source
edge pixels into the unknown canvas before encoding. Previously, grey padding
entered the VAE receptive field and contaminated locked source-edge latents
and positioned anchors with a rectangular boundary. Only the encoding input
changes: the semantic source reference, source rectangle, latent mask and
final composite still use their original geometry. Both CUDA and Vulkan use
this shared preparation path. Ordinary image edits are unchanged.

Zoom requests a 33-pixel Gaussian kernel, blending up to 32 pixels inside
source edges facing generated space (previously 8). For small intersections,
the kernel shrinks to retain an unblended interior at least 32 pixels wide.
Canvas edges without generated space do not fade. The save path retains the
native RGB result and restores source alpha. Crop regeneration is unchanged.

This is a runtime fix with no new C API or worker protocol. Restart Slopus
and update LAN workers to load the replacement library. Regression coverage
checks that unknown canvas pixels cannot affect outpaint encoding, source
pixels remain intact, and small intersections retain an unblended interior.
A real CUDA comparison at 416 x 416, 30 steps and seed 17 was visually checked;
both runs preserved their source interiors exactly and used 174 evaluations.
Slopus's GPU generation/save smoke test also passed with the bundled runtime;
the saved PNG retained the native blend exactly. Inpaint regression tests and
C API/tokenizer tests passed on Windows and Linux, along with the frontend
build, focused Zoom tests and 61 Slopus runtime integration tests.

## CUDA transformer loading memory recovery

Large transformer checkpoints now upload through a bounded staging ring
(two 32 MiB pinned buffers) instead of pinning the entire mapped file. Only
checkpoints at most 64 MiB retain whole-mapping registration. On Windows,
pinning a 20 GB checkpoint alongside the device arena reproduced an OOM at
the conversion/upload boundary despite ample free VRAM. Bounded staging
loaded the same checkpoint and completed repeated forward passes successfully.

SlopFab 1.28.1 prepares the FP16 weight-conversion kernel before querying
free VRAM, and reserves its upload scratch alongside activation headroom. This
avoids budgeting weights against memory that CUDA's lazy kernel loading still
needs. NVIDIA documents this allocation behavior in its
[lazy loading guide](https://docs.nvidia.com/cuda/archive/13.1.0/cuda-programming-guide/04-special-topics/lazy-loading.html).

If an automatic transformer load still receives `cudaErrorMemoryAllocation`,
it synchronizes uploads, releases the partial model, clears the handled CUDA
error and replans with a strictly smaller weight residency. The budget includes
both transfer slots, so each retry actually reduces device memory. Retries are
bounded by the block count and stop when the fixed weights and transfer slots
cannot fit. Explicit offload counts and unrelated errors are not retried.
Precision, references, resolution and sampling settings are preserved.

The Windows and Linux bundles use SlopFab commit `513ba29` (1.28.1), built with
`SLOPFAB_WITH_FFMPEG=OFF`. This fix changes no C API or worker protocol. Rebuild
and restart Slopus and update LAN workers to load the replacement library.
Regression coverage injects allocation failures to check cleanup, smaller
residency, error propagation and exhaustion; CUDA tests compare resident and
offloaded model output, including LoRAs and MotionCache.

Validation: Windows transformer synthetic tests completed 254 checks without
failures (11 deferred CPU-reference checks and one hardware skip). The real
20 GB FP8 checkpoint completed 26 checks without failures; the optional full
49-step run was skipped. Linux recovery, upload and offload comparisons passed,
but its broader transformer suite reported a row-chunk numerical-tolerance
failure in `transformer_row_chunks_match_full_rows` on CUDA 13.3. C API and
embedded-tokenizer tests passed on both platforms. Slopus runtime integration
tests passed with one ignored test.

## API 1.27: decode diagnostics

Successful native generations write an INFO-level `generation.video_decode`
entry to `slopus.log`, with the job ID, runtime version, backend, still-image
flag, output dimensions/frame count and total decode seconds. The `timings`
object contains `secondsPrepare`, `secondsUpscale`, `secondsModelOpen`,
`secondsWeightLoad`, `secondsCompute` and `secondsCleanup`.

Model open covers the file mapping and normalization statistics; weight load
covers decoder/device creation and loading the VAE. Compute includes workspace
allocations, transfers, kernels and tile assembly. Cleanup is the remainder,
including decoder destruction, temporary buffers, mapping teardown and minor
instrumentation overhead. These wall times sum to the total; the measurement
adds no GPU synchronization. Timings are per decode, so multi-edit images log
one entry for each edit under the same job ID. LAN generations log on the worker.

Slopus optionally loads `slopfab_generation_video_decode_timings`, leaving the
existing output ABI unchanged. Older runtimes retain aggregate timing, and a
diagnostic getter failure logs a warning without discarding generated media.
Both bundled runtimes include the new getter. Restart/rebuild the running app
to load the new library and logging code.

## API 1.26: legacy Long Shot latent bridges

Long Shot is no longer offered for new scenes; use Bridge instead. This support
remains for saved projects and their generated media.

Consecutive **Long Shot** scenes alternate fresh anchors and bridges. Generate
all queues 1, 3, 2, 5, 4, 7, 6. A bridge requires completed neighbors with saved
latents. With an even number of scenes, the final scene continues from the
previous anchor using the latest compatible joined archive. Four scenes run
in 1, 3, 2, 4 order. Adding a following Long Shot scene turns that continuation
into a bridge on its next generation.
The two margin controls replace the previous anchor's ending and the following
anchor's beginning in multiples of 17 frames (default 17, zero allowed).
Each anchor must also provide 22 preserved context frames. Use the same canvas,
VAE models and original latent resolution throughout the run. Cite original subject
references in every scene that needs them.

Slopus calls `slopfab_request_set_latent_bridge_files`. The requested gap rounds
up to `17*k+12` frames; output is the full left archive, gap and right archive.
MotionCache is disabled for bridge requests. The next bridge uses the previous
joined archive as its left input, preserving earlier changes to shared anchors.
Scene ranges keep editing coordinates and duration local to each scene while
preview, timeline playback and export use the latest compatible joined decode,
including audio. Regenerating an anchor invalidates joined playback derived
from its old latents. Original anchor archives are never overwritten.

Windows and Linux bundles include API 1.26 builds with FFmpeg disabled. LAN
protocol 9 transfers both archives and preserves margin/context settings;
update the desktop and worker together. Older local runtimes report an API
requirement when a bridge is requested. Planning tests exercise both bundles
with synthetic latent archives, without running model inference.

## API 1.25: generation sample lifetime

Finished generation cleanup calls `slopfab_generation_release_samples` before
`slopfab_generation_destroy`. Sample release is optional when loading older
runtimes; destruction always runs, including if sample release fails. Cleanup
waits for active native work to stop and excludes sample readers. Slopus saves
continuation latents to project files and does not need to retain the native
handle after consuming its output.

Image finalizers consume the single RGBA frame and destroy its native source
before encoding or writing the image. Video output remains available until
WebCodecs has consumed its frames and audio. Cancelled, failed, evicted and
abandoned results use the same ownership cleanup. Requests are destroyed as
soon as generation starts because Slopfab snapshots them in the start call.

Lifecycle tests use an instrumented C ABI fixture to check release/destruction
order, request and callback lifetimes, repeated runs, failures, cancellation
and the older-runtime fallback. A separate test checks that the bundled
runtime exports the new entry point; these tests do not run model inference.

## API 1.43: saved scene latent upscaling

The Scene Generate dropdown offers **Upscale 1.5x**, **Upscale 2x** and
**Upscale 4x** for the selected Take. Escape or clicking outside dismisses it.
Each action queues `slopfab_latent_upscale_decode_file_start`, saves the enlarged
archive with `slopfab_generation_save_latents`, and encodes the decoded video/audio
with WebCodecs into a new Take. No prompt conditioning or diffusion runs. Canvas
dimensions round to the nearest 32 pixels; audio latents and frame counts stay unchanged.

Download the MiniMax H3 latent upscaler under **Settings > Generators > Other
weights**. The action needs that checkpoint and the video/audio VAEs. Protocol 22
transfers those weights and the saved archive to workers, without transformer,
text encoder, tokenizer or LoRAs. Workers need API 1.43 or later.

Each enlarged Take retains its own archive for further upscaling and an
`originalLatentRelativePath` for continuations and bridges. Making it primary
changes the playable video while keeping the scene's reference latents original.
Joined scene ranges and original archives survive history pruning, cancellation
and errors. The former generation-time Latent upscale toggle is removed; legacy
values remain readable but new scene generation ignores them.

## API 1.22: export upscaling

The bundled Windows and Linux runtimes come from SlopFab commit `d4f423f`,
built with `SLOPFAB_WITH_FFMPEG=OFF`. `slopfab_realesrgan_upscale` exposes
Real-ESRGAN x4plus as a streaming RGB callback API; SeedVR2 uses
`slopfab_seedvr2_upscale`. Models stay loaded for the export. The host retains
the frame count, timestamps, audio, WebCodecs encoder and MP4 muxer.

Image and video exports offer None, Real-ESRGAN and SeedVR2. The chosen export
resolution is the final size: Real-ESRGAN produces 4x frames followed by final
resampling, while SeedVR2 restores frames at the chosen output size. SeedVR2
uses five-frame temporal segments for video and a single frame for images,
and currently requires NVIDIA CUDA. Real-ESRGAN supports CUDA and Vulkan.
Image export preserves the source alpha channel, resized to the output size.

Native upscaling uses bounded input/output queues and raw RGBA IPC. These C
APIs require host pixel buffers, so selecting an upscaler adds GPU readback
and upload during export. None keeps the existing GPU export path; preview
and scrubbing do not run the upscaler. Cancellation releases the stream and
discards partial output. Model access is serialized against local generation.

Settings → Generator → Other weights contains the Real-ESRGAN model and the
SeedVR2 3B INT8 model plus its FP16 VAE. Files use the existing native download
cache and progress/cancellation commands; paths remain machine-local.

## API 1.20: single-pass image outpainting

The restored image Extend template uses the existing API with a 16-pixel
inset on each source edge facing generated space. This frees the VAE boundary
row while keeping the source interior pinned. Canvas edges without new space
are not inset. Slopus tone-matches generated bands using locally smoothed opaque
source seam samples. Corrections follow the finite edges and round their corners,
avoiding the rectangular tone shifts of a whole-edge average. High-contrast
residuals are excluded and corrections bounded to avoid spreading displaced
details into halos. It composites the source with a smoothstep fade over those 16 pixels;
the interior and original alpha remain exact. The prompt is optional and uses
the runtime's `Source scene` context without zoom-out instructions or duplicate
reference pictures. This adapts the edge handling in
[ComfyUI-H3VideoOutpaint](https://github.com/TwoAbove/ComfyUI-H3VideoOutpaint)
to single-image generation, including a positioned keyframe of the pinned
source patches. SlopFab 1.27.1 reuses the source VAE rows at their target spatial
coordinates and time on CUDA and Vulkan. This gives the denoiser a spatial
anchor as well as source latent locking and Qwen visual context, without
resizing a second copy of the scene. Video windowing is not needed for stills.

The drawn box sets the aspect ratio. The selected image resolution and aspect
preset set the pixel budget, rounded down to the 32-pixel grid and bounded by
the maximum generation dimensions. The source scales into that output, so a
larger selection reduces its footprint unless the resolution also increases.
Preparation, preview, generation and final PNG use the same mapped geometry.
The Windows and Linux bundles include SlopFab commit `e3ab3be` (1.27.1) with FFmpeg disabled; update LAN
workers alongside the app. The request format and worker protocol are unchanged.

The bundled Windows and Linux runtimes come from SlopFab commit `b7486be`,
built with `SLOPFAB_WITH_FFMPEG=OFF`. The additive
`slopfab_request_set_image_edit_invert_mask` setter makes an image-edit box
identify the preserved original instead of a region to replace.

Extend sends one inverted mask for the placed source rectangle. CUDA and
Vulkan restore original latent context at every denoising step while generating
the entire surround together. Fully contained 16-pixel latent cells are locked;
unaligned boundary cells can generate the seam. Pixel compositing preserves the
exact original rectangle, and Slopus's PNG finalizer retains its original alpha.
The original crop is also shown to Qwen as `Source scene`, supplying visual
meaning without a second, independently resized DiT reference anchor. User
references retain their picture numbering. Source-dependent prompt embeddings
are recomputed to prevent stale conditioning when the image changes.

This replaces sequential, overlapping border edits, which could rewrite the
source context and leave unrelated borders when the original was pasted back.
Selections with too little original context are rejected before generation.

LAN protocol 3 carries the inverted mask. Older workers must be updated because
they would otherwise ignore inversion and repaint the original rectangle.
An older local runtime reports the required API version; ordinary edits remain
supported. Tests cover inverted latent masks, per-step source preservation,
pixel compositing, request validation, serialization, preview and execution on
both backends, and the older-runtime error.

## API 1.18: refmod export

The bundled runtime comes from SlopFab commit `9d45da8`, built with
`SLOPFAB_WITH_FFMPEG=OFF`. API 1.18 adds `slopfab_export_refmod`, which encodes
a request's raw image, video and audio references into a refmod file using only
the VAEs. API 1.17 added version-5 refmod bundles, which `add_refmod` loads.

Slopus calls the export from the work queue for **Export refmod** in References
(see [refmods](refmods.md)). It reuses the existing reference image paths,
prepared video handles and sound PCM, so video and audio are still decoded with
mp4box.js/WebCodecs. Both backends are supported, locally or through the
worker's `/v1/refmods` route. Older runtimes keep working and report that API
1.18 is needed; an older worker asks to be updated.

Tests cover the missing-media, missing-VAE and older-runtime errors, the worker
round trip against a stub, queue ordering and the References UI. An ignored
test (`SLOPUS_E2E_WEIGHTS`) encodes an image, a clip and a sound with real VAEs
and reloads the resulting bundle; it was run once locally. Generation quality
with exported refmods was not evaluated.

## API 1.16: DMAD

The bundled runtime comes from SlopFab commit `017d2b6`, built with
`SLOPFAB_WITH_FFMPEG=OFF`. The DMAD 4-Step LoRA preset downloads the full-critic
adapter and sends its recipe through `slopfab_request_set_sampling_settings`:
re-noising, video/audio sigma shifts 12/2, and base sigmas `[1, .75, .5, .25, 0]`.
The fixed grid takes precedence over scene and other LoRA step counts, and
Slopus disables MotionCache for this recipe. Preview and execution use the
same settings on CUDA and Vulkan. Older runtimes report that API 1.16 is needed.

The recipe is saved with the machine-local LoRA library, independent of the
downloaded filename. Local imports can select **DMAD 4-Step** under **Sampling
recipe**. Disabled and zero-strength adapters do not select the recipe.
The released adapter needs no companion timestep grid; Slopus checks the
adapter header and skips grid preparation for attention/MLP-only adapters.
The new runtime's preparation API requires its reserved argument to be zero.
For legacy AdaLN adapters, Slopus now handles the optional companion download,
using the same pinned revision, size and SHA-256 as the old runtime, then calls
local-only preparation. Custom grid metadata still requires local assets.

The [DMAD model card](https://huggingface.co/ZhengmingYu/DMAD/blob/main/README.md)
describes training on T2VA at 1344x768, 124 frames and 24 fps. SlopFab also
supports applying it to FL2VA; upstream quality results do not establish quality
for this base-model swap or quantized weights. Slopus preserves the project's
chosen dimensions and duration.

Regression tests cover recipe persistence, download discovery, inactive LoRAs,
fixed-grid precedence, and native preview/execution request construction on both
backends. Release checks probe the download URL without fetching the full file.
Full model inference was not rerun for this integration.

## API 1.14: Extend and Bridge

The bundled runtime now builds from SlopFab commit `103687a` with
`SLOPFAB_WITH_FFMPEG=OFF`. API 1.14 adds
`slopfab_request_set_video_transition`: Extend uses the source video's final
22 frames as a VAE-encoded temporal guide, and Bridge adds the end video's
opening 22 frames after the target timeline. Both return only the new segment.
The existing C ABI structures are unchanged. Older DLLs continue to support
ordinary generation and give a specific upgrade error for these scene types.

Slopus supplies source handles in start/end order, omits unrelated frame
anchors and refmods, and generates audio from the text prompt. Source boundary
encodings use SlopFab's existing media cache. The app still demuxes and decodes
videos with mp4box.js/WebCodecs and encodes/muxes output through WebCodecs.

Validation covers source-boundary selection, temporal guide positions, cache
identity, the C API, Rust planning on CUDA/Vulkan, project persistence, UI
selection, and submitted prompts/payloads. Native core/C API suites, Rust
integration tests, frontend tests and the production build pass. Full model
inference and visual seam quality were not evaluated; the GPU was busy with
another workload. The previous locally modified DLL is preserved under
`.git/runtime-backups/` by its SHA-256 filename.

## API 1.13

Reviewed on 2026-09-20 against Slopfab commit `9b61787` and the local
`lib/slopfab/slopfab.dll`, which reports C API `1.13.0`.

## ABI and runtime

The refactor preserves the existing C function signatures and the layouts of
`slopfab_plan`, `slopfab_progress` and `slopfab_output`. Slopus's Rust bindings,
callbacks, reference handles and output ownership remain compatible.

The new session and JSON sampling/conditioning setters are additive. Slopus
can continue using the default session through its serialized generation
queue. `slopfab_reused_models_clear` still clears that default session when
the queue drains. Explicit session bindings are optional for future cache
isolation; they are not required for this update.

The C API continues to return pixels and PCM. Slopus still uses WebCodecs and
MP4 muxing; no FFmpeg dependency is introduced.

## Integration corrections

- Preview and execution requests now supply the same configured model paths.
  The planner reads SafeTensors metadata for model capabilities, geometry,
  sampling grids and conditioning policy. Omitting the transformer during
  preview could report different steps or accept a request execution rejects.
- Generation progress uses the resolved model evaluation count. A fixed grid
  from model or LoRA metadata can override the scene's explicit step count.
- The planning boundary message acknowledges metadata reads. Planning does
  not execute inference, but it is no longer accurate to say it opens no files.
- DLL integration tests use valid SafeTensors fixtures and the new Animate
  recipe diagnostics. Added coverage verifies model-driven sampling, early
  conditioning rejection and fixed-grid/MotionCache incompatibility on both
  CUDA and Vulkan requests. Missing model files still allow generic planning.

Scene and LoRA step overrides remain explicit requests, so the change to
Slopfab's inherited step defaults does not change Slopus's configured counts.
Slopus also supplies an explicit canvas; the CLI's new canvas defaults do not
change project resolution. Unsupported metadata combinations now surface
during planning instead of being deferred until generation.

## LoRA asset preparation

Inference no longer downloads a missing AdaLN timestep grid or rewrites the
adapter to embed it. This affects adapters that need rebasing onto an H3 table
model and do not already have an embedded grid. Slopus calls C API 1.13's
`slopfab_prepare_lora_grid` after downloading a LoRA
and before saving a newly imported local adapter. The LoRA library's **Prepare**
action handles existing files. Current H3 profiles use grid width 2688.

Downloaded and repaired adapters permit the pinned legacy grid download. Local
imports have a **Download missing timestep grid** checkbox; disabling it uses
local assets only. Preparation may embed the grid in the selected file, using
Slopfab's atomic replacement. Slopus updates its download completion record
with the resulting file size and keeps failed preparations unavailable until
retried successfully. Existing adapters without a preparation status remain
usable and can be prepared explicitly when needed.

The native operation runs on a blocking worker and excludes model readers,
generation and removal while replacing the file. The UI shows a preparation
state instead of a fabricated byte percentage. The synchronous API cannot be
cancelled, so the cancel action is unavailable during preparation. An older DLL
can still load, but attempting preparation reports that API 1.13 is required.

For legacy H3 adapters, place `h3_silu_temb_grid.safetensors` beside the adapter,
or use Slopfab's explicit preparation command before selecting it in Slopus:

```powershell
slopfab.exe prepare-lora --adapter "D:\weights\adapter.safetensors" --width 2688 --download
```

That command explicitly downloads the pinned legacy grid and embeds it in the
adapter. Omit `--download` to use local assets only. Custom `slopfab.lora_grid`
metadata requires its declared local asset and matching identity/width; the
legacy downloader cannot supply arbitrary grids. Already embedded adapters
need no migration. The CLI is an alternative for manual/offline setup; normal
Slopus downloads and imports use the DLL directly.

## Validation limits

Slopus Slopfab integration tests cover the updated DLL, including
planning for both backends, Animate, MotionCache, video reference ownership,
continuation and still images. Preparation tests use small local fixtures to
check embedding, idempotence, missing assets, busy model files, older DLLs and
download-record updates. These tests do not run a full model inference;
CUDA/Vulkan numerical output and render performance were not revalidated here.

## Fibo 2.0 (API 1.34)

The bundled Windows and Linux libraries are updated to Slopfab commit `0a902eb`
(API 1.36.0), built with FFmpeg disabled. LAN protocol 17 requires updated workers.

The `fibo2` model uses the Edit Turbo transformer, Qwen3-VL 4B text encoder and
Flux2 VAE. The tokenizer is embedded, and no audio VAE is needed. The generator
uses CUDA with Flash attention and four steps by default.

Generation accepts text alone or up to four reference pictures. Fibo 2.0 Edit
Turbo supports up to three additional pictures per whole-image, box, lasso or
Zoom edit. Cite each reference with `@[ref:<id>]` in the relevant prompt. The
source is image 1 and cited pictures follow in citation order. A reference with
multiple pictures uses one slot per picture. Plain instructions and structured
edit JSON both support citations. Lasso outlines support compound contours.

The bundled runtime uses `native/fibo_references.cmake` to feed the masked
source followed by the cited pictures to both Qwen and the VAE. Planning counts
all inputs toward the tensor indexing limit. LAN workers need this updated
runtime for edits with references.

Shared model capabilities disable video, character sheets, LoRAs/refmods, MotionCache, CFG, LCS and
H3 sampling overrides. Native request validation enforces the same constraints
for local and LAN jobs.

Validation includes native edit planning on both bundled libraries and two
four-step Windows CUDA edits with the same prompt and seed. Changing the color
swatch changes the selected region and preserves all unselected pixels exactly.

The Linux build needs to retain Fibo's `render_text` object from the generation
archive, which is referenced by the CUDA archive later in the link. This bundle
was relinked with `-Wl,-z,defs` and
`-Wl,-u,_ZN7slopfab4fibo11render_textERKNSt7__cxx1112basic_stringIcSt11char_traitsIcESaIcEEE`.
Without that retention, the upstream static archive order leaves an unresolved
symbol in the shared library. Linux plain instructions work; optional structured
`text_render` glyph images still require Windows in this Slopfab version.

## Negative prompts

The image root stores `negativePrompts` by model ID. MOSS sends the selected
text with CFG through `slopfab_request_set_image_guidance`; CFG 1 bypasses the
negative branch. Drafts and generation snapshots retain the authored text.
Worker protocol 15 prevents older workers from silently discarding it.

The shared catalog's `negativePrompt` flag enables authoring and generation.
An optional `negativePromptDisabledReason` displays a disabled field with help;
Fibo Turbo uses this because it has no negative prediction branch. H3 hides the
field. Requests with nonempty negative prompts for unsupported models are
rejected at the native boundary.

Fibo text-to-image is enabled in Slopus and the bundled runtime. The runtime
accepts zero reference images, formats image-free prompts as valid JSON and
skips vision feature injection when there are no image tokens. Verification
includes a real Windows CUDA four-step text-only generation, finite RGB output,
cancellation, and Linux text-only planning. LAN protocol 16 requires workers
with the same source-free Fibo support.

## Fibo Base and Zoom

The Fibo 2.0 Base template uses `fibo2_dev_int8_convrot.safetensors` with the same
Qwen3-VL encoder and Flux2 VAE as Edit Turbo. The per-template `editingModel`
setting defaults off for Base and MOSS and on for Edit Turbo. Legacy templates
inherit their model family's editing capability. Settings, portable `.slop`
files, agent commands and generation requests preserve this flag; both the UI
and native validation prevent editing when it is off. Family capabilities still
limit unsupported operations, including MOSS editing.

Fibo Edit Turbo Zoom generates borders using an explicit even-odd mask: the
output canvas minus the preserved source rectangle. It uses plain Fibo prompts,
without H3 inverted-mask conditioning, Langevin controls or duplicate image
references. Crop-only Zoom uses whole-image refinement at strength 0.65.
The existing runtime (API 1.36.0) supports these masks without a library update.
LAN protocol 17 enforces template editing capabilities on workers.

Validation covers migration, sharing, editing controls, queued requests and
native planning, plus a real four-step CUDA border-mask generation that checks
finite output, exact preserved center pixels and cancellation.
