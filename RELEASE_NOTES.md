# Slopus — 0.4.5

Changes since 0.4.4.

## What's new

- **Weight streaming, lower memory use and faster generation.** Slopus now loads model layers into GPU memory as needed, so supported models can run even when their weights don’t all fit in VRAM at once. MiniMax H3 can also reuse reference calculations to speed up generation.
- **Audio Refine Steps** controls a separate audio pass after MiniMax H3 video generation. Choose up to 64 steps in Advanced options. New and existing sessions start at zero. For a Take with saved latents, open the Generate menu to refine the audio in 2 or 8 steps or regenerate the whole soundtrack. Each option saves a new Take and keeps the video fixed.
- **Speech and dialogue** are now part of Audio, formerly Music. Write multi-speaker scripts for MiniMax H3 or Drama 3. MiniMax H3 supports up to 180 seconds per clip and adjustable step counts. Drama 3 runs on CUDA and Vulkan.
- **Project speakers** can be reused across scripts. Mark an audio reference as Speaker to add a voice to the project. Choose a speaker for each line or create one without a recording. The editor translates emotion, delivery, pause and action tags for each model.
- **Lipsync references** isolate vocals with HTDemucs and use Whisper Small to transcribe a full audio file or a video clip. Click a timestamp to hear the corresponding words or use the transcript to guide a voice.
- **Song extensions** let you replace an ending in ACE Music Flash or YuE2. Click the waveform or score and choose Extend. Slopus keeps the opening and saves the result as a separate variation. The same model must compose and render the song.
- **ABC scores** can be generated separately, edited and reused when rendering a song. Follow the notes and chords during playback, or import a recording and transcribe it with SheetSage2.
- **Separate composer and renderer settings** let you compose with ACE Music Flash and render with YuE2, or try the experimental reverse pairing. ACE Music Flash now supports Vulkan.
- **Audio export** includes songs, speech and dialogue. Filter by Songs or Speech, compare the original with a mastering preset and export the version you hear.
- **ImageSR upscaling** is available for image and video exports, locally or on a LAN worker. Choose the output resolution and adjust Creativity from 0 to 8.
- **Model quantization** can be selected per file in generator templates. Download the chosen weights, switch between cached variants or leave Auto enabled. The selector groups FP8 variants and lists INT4 and W4A8 separately. Added 15 optional weight downloads.

## Fixes and improvements

- Remake replaces Animate in the scene type picker. Existing Animate scenes still render. Duplicating one creates a Remake draft with its video and painted frame selected.
- Back, mouse Back and Alt+Left retrace project tabs, folders and Settings pages. Click the Slopus icon to return directly to Projects.
- The scene and shot editor now shows a clickable path to the video above the board. Video, Scenes and References now use the same toolbar height as Image and Audio.
- In References, Add file can create a reference directly. Right-click the library background for more actions. Audio, video and Lipsync previews now use themed playback controls.
- When a selected audio clip finishes generating, the idle player cues it for playback. Speech stops after each clip, and music autoplay skips speech.
- Generated songs show the seed, composer and renderer used. Enable debug options to inspect the final music or speech prompt.
- In Image, click repeatedly to cycle through overlapping boxes. Nested boxes preview moves and resizes, and resize handles stay square at any aspect ratio.
- MiniMax H3 now caches reference calculations by default on eligible CUDA jobs. Turn off reference caching under Performance to recalculate references at every step.
- Local weight discovery checks Wan2GP and ComfyUI folders earlier. Diagnostics now offers separate VRAM and RAM limits for local CUDA generation.
- Enlarged the startup splash, smoothed initial generation progress and improved recovery guidance after a speech generation failure.
- The bundled runtime is based on SlopFab 0.4.0. Fixed a possible Windows hang during DirectStorage cleanup. LAN workers require protocol 43. Bundled license and notice files now live in `licenses/`.
