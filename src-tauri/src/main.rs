// Prevents an additional console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // A lifecycle hook runs Spectra as a relay (observe.rs): forward and exit
    // before any window or state starts.
    let mut args = std::env::args().skip(1);
    if args.next().as_deref() == Some(spectra_lib::RELAY_FLAG) {
        std::process::exit(spectra_lib::observe_relay(&args.next().unwrap_or_default()));
    }
    spectra_lib::run()
}
