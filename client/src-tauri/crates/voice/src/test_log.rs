//! Test-only log capture (P40 A2).
//!
//! The exported client log must never contain the gateway URL, its host or the
//! media token. The signalling proxy and the engine tests both assert that on
//! the lines they produce, so they share one process-wide sink: the `log` crate
//! accepts a single logger per process, and the tests run in one binary.

use std::sync::{Mutex, Once};

static LINES: Mutex<Vec<String>> = Mutex::new(Vec::new());
static INSTALL: Once = Once::new();

struct Sink;

impl log::Log for Sink {
    fn enabled(&self, _metadata: &log::Metadata<'_>) -> bool {
        true
    }

    fn log(&self, record: &log::Record<'_>) {
        if let Ok(mut lines) = LINES.lock() {
            lines.push(format!("{} {}", record.level(), record.args()));
        }
    }

    fn flush(&self) {}
}

/// Installs the capturing logger once per test binary.
///
/// A logger installed earlier by another test or harness wins; the assertions
/// then see fewer lines, and the tests only look at the lines that exist.
pub fn install() {
    INSTALL.call_once(|| {
        let _ = log::set_logger(&Sink);
        log::set_max_level(log::LevelFilter::Trace);
    });
}

/// Every captured line, with its level.
pub fn lines() -> Vec<String> {
    LINES.lock().map(|lines| lines.clone()).unwrap_or_default()
}
