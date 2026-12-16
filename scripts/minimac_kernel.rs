//! MiniMac-13 row-quantized matrix-vector product. The worker owns linear memory.
#![no_std]
use core::arch::wasm32::*;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! { unreachable() }

/// The caller passes a packed array of f32 row scales followed by signed bytes.
/// The input and output are disjoint f32 spans. All row widths are multiples of 16.
#[no_mangle]
pub unsafe extern "C" fn project(matrix: *const f32, input: *const f32, output: *mut f32, rows: usize, cols: usize) {
    let mut w = matrix.add(rows) as *const i8;
    for i in 0..rows {
        let mut a = f32x4_splat(0.0);
        let mut b = a;
        let mut c = a;
        let mut d = a;
        let mut x = input;
        for _ in 0..cols/16 {
            let q = v128_load(w.cast());
            let lo = i16x8_extend_low_i8x16(q);
            let hi = i16x8_extend_high_i8x16(q);
            a = f32x4_add(a, f32x4_mul(f32x4_convert_i32x4(i32x4_extend_low_i16x8(lo)), v128_load(x.cast())));
            b = f32x4_add(b, f32x4_mul(f32x4_convert_i32x4(i32x4_extend_high_i16x8(lo)), v128_load(x.add(4).cast())));
            c = f32x4_add(c, f32x4_mul(f32x4_convert_i32x4(i32x4_extend_low_i16x8(hi)), v128_load(x.add(8).cast())));
            d = f32x4_add(d, f32x4_mul(f32x4_convert_i32x4(i32x4_extend_high_i16x8(hi)), v128_load(x.add(12).cast())));
            w = w.add(16);
            x = x.add(16);
        }
        let s = f32x4_add(f32x4_add(a,b), f32x4_add(c,d));
        let dot = f32x4_extract_lane::<0>(s) + f32x4_extract_lane::<1>(s) + f32x4_extract_lane::<2>(s) + f32x4_extract_lane::<3>(s);
        *output.add(i) = dot * *matrix.add(i);
    }
}
