// Slopfab 21e93db8. Keep C++ objects and exceptions on this side of the ABI.
#include "slopfab/sheetsage.h"
#include <cstdint>
#include <cstring>
#include <stdexcept>

#ifdef _WIN32
#define EXPORT __declspec(dllexport)
#else
#define EXPORT __attribute__((visibility("default")))
#endif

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
