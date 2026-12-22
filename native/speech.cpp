// Slopus extensions to SlopFab's C API.
#include "capi/internal.h"
#include "drama3.h"
#include "slopfab/safetensors.h"
#include <algorithm>
#include <cmath>
#include <cstring>
#include <stdexcept>

#ifdef _WIN32
#define EXPORT __declspec(dllexport)
#else
#define EXPORT __attribute__((visibility("default")))
#endif

// The DLL's generation runner validates both tensors against the requested
// geometry and starts directly at the configured frozen-video audio pass.
extern "C" EXPORT int slopus_request_audio_upscale_v1(slopfab_request* request,
                                                    const char* path) noexcept {
  if (!request || !path || !*path || !request->options.audio_refine_steps)
    return SLOPFAB_ERR_INVALID_ARGUMENT;
  return slopfab::capi::guarded([&] {
    request->options.init_latents_path = path;
    return SLOPFAB_OK;
  });
}

// Slopfab uses the extension to skip video decoding. The C API's samples
// hook consumes the audio in memory, so this path is never written.
extern "C" EXPORT int slopus_request_h3_speech_v1(slopfab_request* request) noexcept {
  if (!request) return SLOPFAB_ERR_INVALID_ARGUMENT;
  return slopfab::capi::guarded([&] {
    request->request.out_path = "speech.wav";
    return SLOPFAB_OK;
  });
}

struct Voice {
  const char* transcript;
  const uint8_t* samples;
  size_t count;
};

extern "C" EXPORT void slopus_speech_v2(
    const char* model, const char* codec, const char* tokenizer, const char* text,
    uint64_t seed, int max_frames, float temperature, int top_k, float top_p,
    bool vulkan, const Voice* voices, size_t count, void* context,
    bool (*progress)(void*, double),
    void (*finish)(void*, const float*, size_t, bool, const char*)) noexcept {
  try {
    using namespace slopfab;
    drama3::Options o;
    o.vulkan = vulkan;
#if !SLOPFAB_WITH_VULKAN
    if (vulkan) throw std::runtime_error("This runtime lacks Vulkan support.");
#endif
#if !SLOPFAB_WITH_CUDA
    if (!vulkan) throw std::runtime_error("Select Vulkan in Settings to use this runtime.");
#endif
    o.model = model;
    o.codec = codec;
    o.tokenizer = tokenizer;
    o.seed = seed;
    o.max_frames = max_frames;
    o.temperature = temperature;
    o.top_k = top_k;
    o.top_p = top_p;
    o.progress = [&](const char* stage, int step, int total) {
      double f = double(step) / std::max(total, 1);
      double value = !std::strcmp(stage, "reference") ? .05 * f :
                     !std::strcmp(stage, "loading") ? .05 + .1 * f :
                     !std::strcmp(stage, "prompt") ? .15 + .15 * f :
                     !std::strcmp(stage, "speech") ? .30 + .60 * f : .90 + .09 * f;
      if (!progress(context, value)) throw std::runtime_error("Speech generation cancelled.");
    };
    drama3::tagged(text);
    std::vector<drama3::Reference> refs;
    for (size_t i = 0; i < count; ++i) {
      const auto& voice = voices[i];
      drama3::tagged(voice.transcript, static_cast<int>(i));
      std::vector<float> pcm(voice.count);
      std::memcpy(pcm.data(), voice.samples, pcm.size() * sizeof(float));
      if (std::none_of(pcm.begin(), pcm.end(), [](float v) { return std::abs(v) > 1e-6f; }))
        throw std::invalid_argument("The voice reference is silent.");
      refs.push_back({voice.transcript, std::move(pcm)});
    }
    // Match the CLI's preflight checks before allocating GPU buffers.
    {
      SafeTensors weights, decoder;
      weights.open(o.model);
      decoder.open(o.codec);
      auto valid = [](const SafeTensors& file, const char* key, DType type, std::vector<int64_t> shape) {
        auto t = file.find(key);
        return t && t->dtype == type && t->shape == shape;
      };
      if (!valid(weights, "audio_head.weight", DType::kBF16, {4097, 2048}) ||
          !valid(weights, "model.embed_tokens.weight", DType::kBF16, {252288, 2048}) ||
          !valid(weights, "model.layers.39.mlp.experts.down_weight", DType::kF8E4M3, {256, 2048, 512}) ||
          !valid(weights, "tower.heads.8.weight", DType::kBF16, {4096, 2048}) ||
          !valid(decoder, "decoder.model.0.conv.weight", DType::kF32, {1536, 1024, 7}))
        throw std::invalid_argument("Expected Drama 3 FP8 experts, BF16 dense weights and codec.");
    }
    auto rows = drama3::prompt(o, text, refs, false);
    drama3::Speech speech;
    std::vector<float> pcm;
#if SLOPFAB_WITH_VULKAN
    if (o.vulkan) {
      speech = drama3::generate_vulkan(o, rows);
      pcm = drama3::decode_vulkan(o, speech.frames);
    }
#endif
#if SLOPFAB_WITH_CUDA
    if (!o.vulkan) {
      speech = drama3::generate(o, rows);
      pcm = drama3::decode(o, speech.frames);
    }
#endif
    finish(context, pcm.data(), pcm.size(), speech.truncated, "");
  } catch (const std::exception& e) {
    finish(context, nullptr, 0, false, e.what());
  } catch (...) {
    finish(context, nullptr, 0, false, "Drama 3 synthesis failed.");
  }
}
