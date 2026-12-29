//! Unpacks one frame of a GIF with the `gif` crate. The caller finds the frames in
//! the file and puts them together, so this needs no other frame and keeps none.

use gif::{ColorOutput, DecodeOptions};
use std::cell::UnsafeCell;

struct Buffers {
    input: Vec<u8>,
    output: Vec<u8>,
}

struct Shared(UnsafeCell<Buffers>);
// WebAssembly runs this on one thread
unsafe impl Sync for Shared {}

static BUFFERS: Shared = Shared(UnsafeCell::new(Buffers {
    input: Vec::new(),
    output: Vec::new(),
}));

#[allow(clippy::mut_from_ref)]
fn buffers() -> &'static mut Buffers {
    // no call of an export happens inside another one
    unsafe { &mut *BUFFERS.0.get() }
}

/// Where to write the next file. It moves with each call.
#[no_mangle]
pub extern "C" fn input(length: usize) -> *mut u8 {
    let input = &mut buffers().input;
    input.clear();
    input.reserve_exact(length);
    input.resize(length, 0);
    input.as_mut_ptr()
}

/// Unpacks the first frame of the file in `input`. Returns where its color numbers
/// are, row by row, or 0 when it cannot be read.
#[no_mangle]
pub extern "C" fn decode() -> *const u8 {
    let Buffers { input, output } = buffers();
    match read_frame(input, output) {
        Some(()) => output.as_ptr(),
        None => std::ptr::null(),
    }
}

fn read_frame(input: &[u8], output: &mut Vec<u8>) -> Option<()> {
    let mut options = DecodeOptions::new();
    options.set_color_output(ColorOutput::Indexed);
    let mut decoder = options.read_info(input).ok()?;
    decoder.next_frame_info().ok()??;
    let size = decoder.buffer_size();
    if output.len() < size {
        output.clear();
        output.reserve_exact(size);
        output.resize(size, 0);
    }
    decoder.read_into_buffer(&mut output[..size]).ok()
}
