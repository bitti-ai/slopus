use super::{c_char, c_void, AtomicBool, CStr, FilterType, Ordering, RgbaImage, Stream};

// SlopFab API 1.58. Counts are floats, and frames are nested inside each RGB plane.
#[repr(C)]
struct Options {
    model: *const c_char,
    vae: *const c_char,
    scale: i32,
    creativity: i32,
    tile_size: i32,
    streaming: i32,
    device: i32,
}
type Progress = unsafe extern "C" fn(*const c_char, f64, *mut c_void) -> i32;
type Upscale = unsafe extern "C" fn(
    *const Options,
    i32,
    *const f32,
    usize,
    i32,
    i32,
    i32,
    *mut f32,
    usize,
    Progress,
    *mut c_void,
) -> i32;

unsafe extern "C" fn progress(_: *const c_char, _: f64, user: *mut c_void) -> i32 {
    let stop = unsafe { &*user.cast::<AtomicBool>() };
    i32::from(!stop.load(Ordering::Relaxed))
}

fn native_scale((w, h): (u32, u32), (width, height): (u32, u32)) -> u32 {
    // Choose the smallest pass that covers the requested size. Avoid oversize
    // intermediate images when either dimension already approaches the limit.
    let needed = width.div_ceil(w).max(height.div_ceil(h));
    let scale = if needed <= 1 {
        1
    } else if needed == 2 {
        2
    } else {
        4
    };
    if w.max(h) > 8192 {
        1
    } else if w.max(h) > 4096 {
        scale.min(2)
    } else {
        scale
    }
}

fn pack(frames: &[Vec<u8>], pixels: usize) -> Vec<f32> {
    let plane = frames.len() * pixels;
    let mut data = vec![0.0; 3 * plane];
    for (f, frame) in frames.iter().enumerate() {
        for (i, rgba) in frame.chunks_exact(4).enumerate() {
            for c in 0..3 {
                data[c * plane + f * pixels + i] = f32::from(rgba[c]) / 255.0;
            }
        }
    }
    data
}

fn unpack(data: &[f32], frame: usize, w: u32, h: u32) -> RgbaImage {
    let plane = data.len() / 3;
    let mut image = RgbaImage::new(w, h);
    for (i, pixel) in image.pixels_mut().enumerate() {
        for c in 0..3 {
            let value = data[c * plane + frame * (w * h) as usize + i];
            pixel[c] = (value.clamp(0.0, 1.0) * 255.0).round() as u8;
        }
        pixel[3] = 255;
    }
    image
}

pub(super) fn run(
    library: &libloading::Library,
    model: &CStr,
    vae: &CStr,
    creativity: u8,
    backend: i32,
    segment_frames: i32,
    stream: &mut Stream<'_>,
) -> Result<(i32, u64), String> {
    let upscale = unsafe { library.get::<Upscale>(b"slopfab_imagesr_upscale\0") }
        .map_err(|_| "ImageSR export requires SlopFab API 1.58 or later.")?;
    let (w, h) = stream.input;
    let scale = native_scale(stream.input, stream.output);
    let (ow, oh) = (w * scale, h * scale);
    let options = Options {
        model: model.as_ptr(),
        vae: vae.as_ptr(),
        scale: scale as i32,
        creativity: creativity.into(),
        tile_size: 128,
        streaming: 0,
        device: 0,
    };
    // Amortize model loading over short video segments. Limit the output
    // float buffer to 128 MiB per batch, or one frame for larger sizes.
    let output_len = ow as usize * oh as usize * 3;
    let batch =
        (128 * 1024 * 1024 / (output_len * 4)).clamp(1, segment_frames.clamp(1, 5) as usize);
    let mut written = 0;
    let mut finished = false;
    let check = || {
        if stream.cancelled.load(Ordering::Relaxed) {
            Err("Upscaling cancelled.".to_string())
        } else {
            Ok(())
        }
    };
    while !finished {
        let mut frames = Vec::with_capacity(batch);
        for _ in 0..batch {
            check()?;
            let Some(frame) = (stream.read)()? else {
                finished = true;
                break;
            };
            if frame.len() != (w * h) as usize * 4 {
                return Err("Invalid ImageSR frame length.".into());
            }
            frames.push(frame);
        }
        let count = frames.len();
        if count == 0 {
            break;
        }
        let input = pack(&frames, (w * h) as usize);
        drop(frames);
        let mut output = vec![0.0; output_len * count];
        // All buffers, paths and the stop flag remain live for this synchronous call.
        let status = unsafe {
            upscale(
                &options,
                backend,
                input.as_ptr(),
                input.len(),
                count as i32,
                h as i32,
                w as i32,
                output.as_mut_ptr(),
                output.len(),
                progress,
                std::ptr::from_ref(stream.cancelled).cast_mut().cast(),
            )
        };
        check()?;
        if status != 0 {
            return Ok((status, written));
        }
        for frame in 0..count {
            check()?;
            let image = unpack(&output, frame, ow, oh);
            let image = if (ow, oh) == stream.output {
                image
            } else {
                image::imageops::resize(
                    &image,
                    stream.output.0,
                    stream.output.1,
                    FilterType::Lanczos3,
                )
            };
            (stream.write)(image.into_raw())?;
            written += 1;
        }
    }
    Ok((0, written))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_channel_and_frame_order() {
        let frames = [
            vec![255, 0, 0, 255, 0, 255, 0, 255],
            vec![0, 0, 255, 255, 255, 255, 0, 255],
        ];
        let data = pack(&frames, 2);
        assert_eq!(data, [1., 0., 0., 1., 0., 1., 0., 1., 0., 0., 1., 0.]);
        for (i, expected) in frames.iter().enumerate() {
            assert_eq!(unpack(&data, i, 2, 1).as_raw(), expected);
        }
    }

    #[test]
    fn selects_native_scale_for_requested_size() {
        for (size, scale) in [
            (640, 1),
            (1024, 1),
            (1440, 2),
            (2048, 2),
            (3000, 4),
            (5120, 4),
        ] {
            assert_eq!(native_scale((1024, 512), (size, size / 2)), scale);
        }
        assert_eq!(native_scale((8000, 4000), (16384, 8192)), 2);
    }

    #[test]
    #[ignore = "Requires ImageSR weights and a GPU"]
    fn restores_frames_on_gpu() {
        use super::super::{run, UpscaleConfig, UpscaleMethod};
        let config = UpscaleConfig {
            method: UpscaleMethod::Imagesr,
            model_path: std::env::var("SLOPFAB_IMAGESR_MODEL").unwrap(),
            vae_path: Some(std::env::var("SLOPFAB_IMAGESR_VAE").unwrap()),
            creativity: Some(4),
        };
        let mut frames = [[210, 40, 35, 255], [35, 40, 210, 255]]
            .map(|pixel| pixel.repeat(96 * 64))
            .into_iter();
        let mut output = Vec::new();
        let vulkan = std::env::var_os("SLOPUS_TEST_VULKAN").is_some();
        let count = run(
            &config,
            (96, 64),
            (180, 120),
            5,
            vulkan,
            &AtomicBool::new(false),
            &mut || Ok(frames.next()),
            &mut |bytes| {
                output.push(bytes);
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(count, 2);
        assert_eq!(output.len(), 2);
        for (frame, dominant) in output.iter().zip([0, 2]) {
            assert_eq!(frame.len(), 180 * 120 * 4);
            assert!(
                frame
                    .chunks_exact(4)
                    .filter(|p| p[dominant] > p[2 - dominant])
                    .count()
                    > 180 * 120 / 2
            );
        }
    }
}
