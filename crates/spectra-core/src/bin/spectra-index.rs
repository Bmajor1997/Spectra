//! `spectra-index` — headless access to the Spectra core.
//!
//! ```text
//! spectra-index scene <repo-root>            # scene JSON on stdout
//! spectra-index read  <repo-root> <rel-path> # source JSON on stdout
//! spectra-index stats <repo-root>            # human-readable summary
//! ```
//!
//! Used by the browser development bridge and for benchmarking. All paths go
//! through the same boundary checks as the desktop shell.

use spectra_core::{build_scene, source::read_source, IndexOptions, LayoutEngine};
use std::path::PathBuf;
use std::process::ExitCode;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().collect();
    let usage = || {
        eprintln!("usage: spectra-index <scene|stats> <root> | read <root> <rel-path>");
        ExitCode::from(2)
    };
    if args.len() < 3 {
        return usage();
    }
    let root = PathBuf::from(&args[2]);
    match args[1].as_str() {
        "scene" | "stats" => {
            match build_scene(&root, &IndexOptions::default(), &LayoutEngine::default()) {
                Ok(scene) => {
                    if args[1] == "scene" {
                        println!("{}", serde_json::to_string(&scene).expect("serialise"));
                    } else {
                        let s = &scene.stats;
                        println!(
                        "{}: {} dirs, {} files, depth {}, {} changed, radius {:.1}, index {:.1} ms, layout {:.1} ms{}",
                        scene.repo.name, s.dirs, s.files, s.max_depth, s.changed, s.radius, s.index_ms, s.layout_ms,
                        if s.truncated { " (truncated)" } else { "" }
                    );
                    }
                    ExitCode::SUCCESS
                }
                Err(e) => {
                    eprintln!("error: {e}");
                    ExitCode::FAILURE
                }
            }
        }
        "read" if args.len() == 4 => match read_source(&root, &args[3]) {
            Ok(f) => {
                println!("{}", serde_json::to_string(&f).expect("serialise"));
                ExitCode::SUCCESS
            }
            Err(e) => {
                eprintln!("error: {e}");
                ExitCode::FAILURE
            }
        },
        _ => usage(),
    }
}
