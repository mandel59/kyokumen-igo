//! Experiment ABI. One instance per session, at most eight batches of 153 points.
use std::arch::wasm32::*;

const POINTS: usize = 153;
const CHANNELS: usize = 64;
const WORDS: usize = 8 * POINTS * CHANNELS;

#[repr(C, align(16))]
struct Scratch {
    input: [f32; WORDS],
    output: [f32; WORDS],
    indices: [u32; POINTS * 4],
    weights: [f32; POINTS * 4],
}
static mut SCRATCH: Scratch = Scratch {
    input: [0.; WORDS], output: [0.; WORDS],
    indices: [0; POINTS * 4], weights: [0.; POINTS * 4],
};

#[no_mangle]
pub extern "C" fn scratch() -> *mut u8 {
    (&raw mut SCRATCH).cast()
}

#[no_mangle]
pub unsafe extern "C" fn aggregate(batch: usize) {
    assert!((1..=8).contains(&batch));
    for point in 0..POINTS {
        let mut offsets = [0; 4];
        let mut weights = [f32x4_splat(0.); 4];
        for k in 0..4 {
            let slot = point * 4 + k;
            let neighbour = SCRATCH.indices[slot] as usize;
            assert!(neighbour < POINTS);
            offsets[k] = neighbour * CHANNELS;
            weights[k] = f32x4_splat(SCRATCH.weights[slot]);
        }
        for b in 0..batch {
            let start = b * POINTS * CHANNELS;
            for c in (0..CHANNELS).step_by(4) {
                let mut total = f32x4_splat(0.);
                for k in 0..4 {
                    let ptr = &raw const SCRATCH.input[start + offsets[k] + c];
                    total = f32x4_add(total, f32x4_mul(weights[k], v128_load(ptr.cast())));
                }
                let dest = &raw mut SCRATCH.output[start + point * CHANNELS + c];
                v128_store(dest.cast(), total);
            }
        }
    }
}
