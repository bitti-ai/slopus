// Slopfab 0260b13c. Keep C++ objects and exceptions on this side of the ABI.
#include "slopfab/audio/mastering.h"
#include "slopfab/sheetsage.h"
#include "slopfab/separate.h"
#include "slopfab/transcribe.h"
#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <stdexcept>

#ifdef _WIN32
#define EXPORT __declspec(dllexport)
#else
#define EXPORT __attribute__((visibility("default")))
#endif

// Template strings belong to Slopfab. The caller copies them before unloading.
extern "C" EXPORT bool slopus_mastering_templates_v1(
    void* context, void (*item)(void*, const char*, const char*)) noexcept {
  try {
    for (const auto& preset : slopfab::audio::mastering_templates())
      item(context, preset.name, preset.description);
    return true;
  } catch (...) {
    return false;
  }
}

// The webview supplies decoded interleaved floats. The Rust caller owns the
// buffer throughout and receives exactly the same number of frames back.
extern "C" EXPORT bool slopus_master_song_v1(
    uint8_t* samples, size_t bytes, int channels, int rate, const char* name,
    void* context, bool (*progress)(void*, double), char* error, size_t capacity) noexcept {
  try {
    using namespace slopfab::audio;
    if (channels < 1 || channels > 2 || !bytes || bytes % (channels * sizeof(float)))
      throw std::invalid_argument("Invalid song samples.");
    std::vector<float> pcm(bytes / sizeof(float));
    std::memcpy(pcm.data(), samples, bytes);
    const auto settings = mastering_settings(name, analyze_song(pcm, channels, rate), rate);
    double fraction = 0.2;
    process_song(pcm, channels, rate, settings, [&](const char*) {
      if (!progress(context, fraction))
        throw std::runtime_error("Mastering cancelled.");
      fraction = std::min(0.9, fraction + 0.08);
    });
    std::memcpy(samples, pcm.data(), bytes);
    return true;
  } catch (const std::exception& e) {
    std::snprintf(error, capacity, "%s", e.what());
  } catch (...) {
    std::snprintf(error, capacity, "Song mastering failed.");
  }
  return false;
}

// HTDemucs takes 44.1 kHz interleaved stereo. Whisper consumes only the
// isolated vocal stem, so all times are relative to the saved WAV.
extern "C" EXPORT void slopus_lipsync_v1(
    const uint8_t* samples, size_t bytes, const char* demucs, const char* whisper,
    void* context, bool (*progress)(void*, double),
    void (*cue)(void*, double, double, const char*),
    void (*finish)(void*, const float*, size_t, const char*, const char*)) noexcept {
  try {
    if (!bytes || bytes % (2 * sizeof(float)))
      throw std::invalid_argument("Invalid stereo audio.");
    std::vector<float> vocals;
    {
      std::vector<float> pcm(bytes / sizeof(float));
      std::memcpy(pcm.data(), samples, bytes);
      slopfab::demucs::Options options;
      options.model = demucs;
      options.progress = [&](double value, const std::string&) {
        return progress(context, 0.65 * value);
      };
      auto result = slopfab::demucs::separate(pcm, options);
      auto stem = std::find(result.sources.begin(), result.sources.end(), "vocals");
      if (stem == result.sources.end())
        throw std::runtime_error("HTDemucs returned no vocal track.");
      vocals = std::move(result.stems.at(stem - result.sources.begin()));
    }
    slopfab::whisper::Options options;
    options.model = whisper;
    options.word_timestamps = true;
    bool cancelled = false;
    options.progress = [&](double value, const std::string&) {
      cancelled = !progress(context, 0.65 + 0.35 * value);
      return !cancelled;
    };
    auto run = [&] { return slopfab::whisper::transcribe(vocals, 44100, 2, options); };
    slopfab::whisper::Result transcript;
    try {
      transcript = run();
    } catch (const std::runtime_error&) {
      if (cancelled || !progress(context, 0.65))
        throw;
      options.backend = "cpu";
      transcript = run();
    }
    for (const auto& segment : transcript.segments) {
      if (segment.words.empty())
        cue(context, segment.start, segment.end, segment.text.c_str());
      for (const auto& word : segment.words)
        cue(context, word.start, word.end, word.text.c_str());
    }
    finish(context, vocals.data(), vocals.size(), transcript.language.c_str(), transcript.text.c_str());
  } catch (const std::exception& e) {
    finish(context, nullptr, 0, nullptr, e.what());
  } catch (...) {
    finish(context, nullptr, 0, nullptr, "Lipsync generation failed.");
  }
}

// All pointers are borrowed for this synchronous call. The caller copies the
// result or diagnostic before the callback returns.
extern "C" EXPORT void slopus_transcribe_v1(
    const uint8_t* samples, size_t bytes, int channels, const char* model,
    const char* heads, void* context, bool (*progress)(void*, double),
    void (*finish)(void*, bool, const char*)) noexcept {
  try {
    std::vector<float> pcm(bytes / sizeof(float));
    std::memcpy(pcm.data(), samples, pcm.size() * sizeof(float));
    slopfab::sheetsage::Options options;
    options.model = model;
    options.heads = heads;
    bool cancelled = false;
    options.progress = [&](const std::string&, double fraction) {
      if (!progress(context, fraction)) {
        cancelled = true;
        throw std::runtime_error("Song import cancelled.");
      }
    };
    auto run = [&] { return slopfab::sheetsage::transcribe(pcm, 48000, channels, options); };
    slopfab::sheetsage::Result score;
    try {
      score = run();
    } catch (const std::runtime_error&) {
      if (cancelled || !progress(context, 0))
        throw;
      options.backend = "cpu";
      score = run();
    }
    finish(context, true, score.abc.c_str());
  } catch (const std::exception& e) {
    finish(context, false, e.what());
  } catch (...) {
    finish(context, false, "SheetSage2 transcription failed.");
  }
}
