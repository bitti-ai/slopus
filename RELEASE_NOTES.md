# Slopus — 0.4.4

## 0.4.4

- The scene and shot editor shows the video name and clickable folder path above the scenes, alongside scene and shot counts.
- Back and the mouse Back button retrace project tabs, folders and Settings pages. Click the Slopus icon to return directly to Projects.
- Matched the Video, Scenes and References toolbar heights to Image and Audio.
- Click the waveform or score of a song composed and rendered with ACE Music Flash or YuE2, then choose Extend to keep the opening and generate a new ending as a separate variation.
- Choose ImageSR for image or video export. Set Creativity from 0 to 8 and choose the output resolution. ImageSR runs locally or on a LAN worker.
- Choose quantization for individual model files in generator templates. Download the selected weights, switch between cached variants or leave Auto on for GPU-based selection.
- Added 15 optional weight downloads across MiniMax H3, FastH3 Omni, Viggle Animate, Krea, Fibo, MOSS and MiniMax Music 3. FP8, scaled FP8 and MXFP8 share one FP8 option. INT4 and W4A8 stay separate.
- In References, use Add file with nothing selected to create a reference directly. Right-click the library background to add references, select all or change the view.
- Mark an audio reference as Speaker to make it available in every speech script in that project. Preview audio, video and Lipsync tracks with themed playback controls.
- Edit dialogue directly in the Audio panel. Choose a project speaker or create a speaker without a recording from each line’s dropdown. Changes save as you type.
- When a selected song or speech clip finishes generating in Audio, the idle player loads it so you can press Play to listen.
- In Video → Advanced options, Audio Refine Steps adds up to 64 steps after generation. Refinement starts at 0 for new and existing sessions.
- Set MiniMax H3 speech generation steps per clip in Audio, or reset to the generator’s speech default.
- Speech stops after each clip. Music autoplay skips speech clips and continues to the next song in the folder.
- With debug options enabled, use Debug prompt in Audio to inspect the exact text sent to music and speech generators, including translated dialogue cues, reference transcripts, lyrics and input scores.
- Add emotion, delivery, pause and action chips to speech scripts and dialogue lines. Slopus translates them for MiniMax H3 and Drama 3.
- In Audio, choose MiniMax H3 to generate up to 180 seconds of speech. Set the language, delivery and duration. Use the References template to guide up to three voices with recordings, without typing transcripts.
- Music is now Audio. Drama 3 now supports Vulkan for speech, dialogue and voice references. Pair recordings with transcripts to guide each voice, or use a Lipsync reference to fill in the words.
- Set separate VRAM and RAM limits in Settings → Diagnostics to emulate smaller machines during local CUDA generation. Restart Slopus to apply changes.
- Export songs, speech and dialogue from Export → Audio. In mixed libraries, filter by Songs or Speech to find a track.
- Choose a SlopFab mastering template in Export → Audio and switch between the original and mastered sound in the player. Export saves the version you hear.
- Generate a separate Lipsync reference from a full audio file or a selected video clip with audio. HTDemucs isolates vocals and Whisper Small creates a transcript with clickable word timestamps. Both models are available under Other weights.
- Slopus now opens with a small, centered splash window and a loading bar for at least two seconds. The workspace then opens at its saved size and position.
- Slopus checks common model folders and local file indexes first, then scans remaining folders in parallel. It verifies renamed weights with SHA-256.
- The search runs once and retries on the next launch if cancelled. Run another search from Settings → Generators → Find local weights. Removing a linked weight leaves the original file in place.
- Slopus now includes Windows and Linux x64 worker packages. Settings → Workers can send a signed update over the LAN and restart an idle worker. Workers older than 0.4.4 need one manual upgrade.
- Added ACE Music Flash for 48 kHz stereo songs and instrumentals on CUDA or Vulkan, with optional lyrics and ABC scores. The template uses a single INT8 ConvRot download with a 6 GB VRAM threshold.
- Open a new or existing ACE Music Flash or YuE2 song to edit its ABC source. Choose Generate ABC from the arrow beside Generate to compose a score without rendering audio. Generate reuses the saved score.
- Follow the ABC notes and chord guide during playback and seek on the waveform.
- Import a song from the Music toolbar or context menu to keep a playable recording and transcribe its melody and chords to ABC. Download SheetSage2 in Settings → Generators → Other.
- Generated songs show the seed, composer and renderer used. Copy the seed or reuse an available template from the Generation panel.
- On Windows, Slopus and LAN workers support DirectStorage for eligible H3 and Qwen weights on CUDA and Vulkan. MOSS and Fibo also use it for diffusion weights on Vulkan.
- Updated SlopFab to revision `c9cbaeea` based on 0.3.1. MiniMax H3 uses less memory for prompt encoding on CUDA, and Windows reads large checkpoint ranges in parallel. LAN workers require protocol 42.

## 0.4.3

- The agent can prepare saved-image edits with lasso masks, Zoom/extend drafts and character sheets, adjust their settings, and generate into the prepared image-bar entries. Template drafts can also be edited and executed from the image inspector.
- Selecting an image-scene object fades the other bounding-box names to emphasize the selection.
- Fixed long agent conversations creating a scrollbar for the entire application window; scrolling stays within the panels.
- Fixed Claude agent startup failures on Windows when application instructions exceed the command-line limit.
- Fixed Codex agent approval warnings by explicitly using non-interactive approval settings with its read-only sandbox.
- Added experimental Ideogram 4.6 image generation and masked editing on CUDA and Vulkan, with structured JSON captions, composition controls, lettering, palettes and up to nine reference images.
- Added Ideogram Zoom for border extension and crop refinement, plus character sheets with selectable close-up, front, side and back views. Character sheets use the source for identity and share the generated front view as an outfit reference.
- Ideogram defaults to 12 steps, including new image requests and character sheets; explicitly selected step counts are preserved.
- Added CUDA and Vulkan support for Ideogram W4A8, W6A8 and INT8 ConvRot transformers and INT8 ConvRot text encoders.
- Improved Ideogram sampling, reference conditioning, CUDA precision and attention performance, with reduced memory overhead. Ordinary edits restore unchanged regions; Zoom and character sheets disable this restoration to allow borders and poses to change.
- Fixed MiniMax H3 Image masked edits to preserve reference geometry.
- Added pi-H3 two-step and four-step DWD generators, including both INT8 ConvRot adapter downloads and first/last-image conditioning. Video pixels are generated directly without a video VAE decoder.
- Added Hybrid DMAD-PDMD with INT8 and W6A8 downloads and its eight-update default.
- Added Viggle Remake, the newer replacement for Viggle Animate, with Swap and Edit generators, source-video and painted-image selection, custom step counts, optional timeline pins, and keyframe release controls.
- First & Last Frame scenes now use native image anchors on CUDA and Vulkan.
- Updated Windows and Linux Slopfab runtimes to API 1.55 with Ideogram 4.6 support. LAN workers must be updated to protocol 36.

## 0.4.2

- Image resolution selection fixed for MiniMax H3.
- Character sheet generation support fixed for MiniMax H3.
- Zoom generation support fixed for MiniMax H3.

## 0.4.1

Changes since 0.4.0.

### What's new

- **Video references:** Create a reference from a generated Scene or Shot using its context menu. Scenes select the whole video; Shots retain the full source with their exact time range selected. Video references now support clips shorter than two seconds.
- **Song variations:** Duplicate a song into a draft with the same title, lyrics, style and settings. Use Generate's dropdown to queue up to 100 variations with different seeds.
- **MiniMax H3 Image:** Six-step image generation, image references, masked edits and Zoom on CUDA or Vulkan, with downloadable transformer variants and its dedicated image VAE. Shares the selected text encoder and tokenizer with MiniMax H3 video, reusing existing downloads.

### Fixes and improvements

- Updated the bundled Slopfab runtime to 0.2.0, including a higher MiniMax H3 Image canvas limit of 20 MP.
- MiniMax H3 Image resolution presets use four times the width and height. Switching image models keeps the same preset position; sizes above 20 MP are unavailable.
- Fixed Extend rejecting editing drafts that already have a saved source image.
- YuE2 now defaults to six flow steps with DPM++ 2M. The previous Midpoint solver remains available in music's Advanced settings, and saved generator templates using the old 32-step default upgrade once to six steps.
- On first launch after updating, each recent project gets a one-time cleanup of orphaned generated media, latents and caches. Other projects receive the cleanup when first opened; files still referenced by the project are preserved.
- Saving now deletes unused files from replaced video takes and removed video, image and music generations, including latents and derived caches. Files still used by timeline clips, references or other generations are preserved; saved deletions cannot be undone.
- Fixed the image editor's Generate dropdown arrow colors when generation is unavailable, while keeping available options accessible.
- Linux packages and the bundled generation runtime now target Ubuntu 22.04 compatibility; AppImages exclude CUDA driver stubs.
