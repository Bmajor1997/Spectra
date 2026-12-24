//! The unified activity timeline (master brief §29): a persistent, per
//! repository record of what happened, kept on this device.
//!
//! Each entry says how Spectra knows it:
//! - `observed`: Spectra did it or saw it itself (an approval, an exit code, a
//!   save, a change of HEAD seen on rescan);
//! - `reported`: an agent's own output said so (a file it says it changed, a
//!   message it wrote); not checked against the disk;
//! - `verified`: an outcome confirmed independently (an accepted independent
//!   verification of an assignment).
//!
//! Text that looks like a credential is withheld before writing, using
//! Guardian's check (it can miss secrets). Previews are short. Files are
//! JSON lines, one per repository, owner-only on Unix, and capped in size: the
//! oldest entries are dropped first.
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

/// Characters kept from a summary.
const SUMMARY: usize = 240;
/// A repository's file is compacted to about half when it grows past this.
const MAX_BYTES: u64 = 4 * 1024 * 1024;
/// At most this many entries are returned by one read.
pub const READ_LIMIT: usize = 5000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Observed,
    Reported,
    Verified,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub at_ms: u64,
    /// A fixed category ("Agent", "Assignment", "Check", "File", "Git", "Incident", …).
    pub category: String,
    /// The event name, e.g. `process-success` or `file-reported`.
    pub event: String,
    pub outcome: String,
    /// Informational, low, moderate, high or critical.
    pub severity: String,
    /// Who: an agent session label ("CL-01"), "You" or "Spectra".
    pub actor: String,
    pub source: Source,
    pub summary: String,
    /// A repository-relative file, when the entry concerns one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    /// The agent run it belongs to, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run: Option<u64>,
}

impl Entry {
    /// An entry with the summary shortened and withheld when it looks sensitive.
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        at_ms: u64,
        category: &str,
        event: &str,
        outcome: &str,
        severity: &str,
        actor: &str,
        source: Source,
        summary: &str,
    ) -> Self {
        Entry {
            at_ms,
            category: category.into(),
            event: event.into(),
            outcome: outcome.into(),
            severity: severity.into(),
            actor: actor.into(),
            source,
            summary: clean(summary),
            path: None,
            run: None,
        }
    }
    pub fn path(mut self, path: Option<&str>) -> Self {
        self.path = path
            .filter(|p| !crate::guardian::secret_like(p))
            .map(|p| p.chars().take(SUMMARY).collect());
        self
    }
    pub fn run(mut self, run: u64) -> Self {
        self.run = Some(run);
        self
    }
}

/// One line, shortened, with anything that looks like a credential withheld.
pub fn clean(text: &str) -> String {
    if crate::guardian::secret_like(text) {
        return "[withheld: looks sensitive]".into();
    }
    let one = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if one.chars().count() > SUMMARY {
        format!("{}…", one.chars().take(SUMMARY).collect::<String>())
    } else {
        one
    }
}

/// What a read found.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Read {
    /// Oldest first.
    pub entries: Vec<Entry>,
    /// Lines that could not be read and were skipped.
    pub skipped: usize,
    /// Older entries exist beyond the read limit.
    pub truncated: bool,
    /// The file could not be read at all.
    pub error: Option<String>,
    /// Git's commits, which are read with it, could not be read.
    pub commits_error: Option<String>,
}

pub struct Timeline {
    dir: PathBuf,
}

/// Repository keys are `r` and 16 hex digits (see `RepoId::for_root`); nothing
/// else may name a file.
pub(crate) fn valid(repo: &str) -> bool {
    repo.len() == 17 && repo.starts_with('r') && repo[1..].bytes().all(|b| b.is_ascii_hexdigit())
}

impl Timeline {
    /// Timeline files live in `dir` (created on first write).
    pub fn new(dir: PathBuf) -> Self {
        Timeline { dir }
    }

    fn file(&self, repo: &str) -> Result<PathBuf, String> {
        if !valid(repo) {
            return Err("Not a repository key".into());
        }
        Ok(self.dir.join(format!("{repo}.jsonl")))
    }

    pub fn append(&self, repo: &str, entry: &Entry) -> Result<(), String> {
        let file = self.file(repo)?;
        fs::create_dir_all(&self.dir).map_err(|_| "Cannot create the timeline folder")?;
        if fs::symlink_metadata(&file).is_ok_and(|m| !m.is_file()) {
            return Err("The timeline file is not a regular file".into());
        }
        let mut line = serde_json::to_string(entry).map_err(|_| "Cannot encode the entry")?;
        line.push('\n');
        let mut options = OpenOptions::new();
        options.create(true).append(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let mut f = options
            .open(&file)
            .map_err(|_| "Cannot open the timeline")?;
        f.write_all(line.as_bytes())
            .map_err(|_| "Cannot write the timeline")?;
        if f.metadata().map(|m| m.len()).unwrap_or(0) > MAX_BYTES {
            drop(f);
            compact(&file)?;
        }
        Ok(())
    }

    /// The latest entries, oldest first, at most [`READ_LIMIT`].
    pub fn read(&self, repo: &str) -> Read {
        let file = match self.file(repo) {
            Ok(f) => f,
            Err(e) => {
                return Read {
                    error: Some(e),
                    ..Default::default()
                }
            }
        };
        let text = match fs::read(&file) {
            Ok(b) => String::from_utf8_lossy(&b).into_owned(),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Read::default(),
            Err(_) => {
                return Read {
                    error: Some("The timeline file could not be read".into()),
                    ..Default::default()
                }
            }
        };
        let mut out = Read::default();
        for line in text.lines().filter(|l| !l.trim().is_empty()) {
            match serde_json::from_str::<Entry>(line) {
                Ok(e) => out.entries.push(e),
                Err(_) => out.skipped += 1,
            }
        }
        if out.entries.len() > READ_LIMIT {
            out.entries.drain(..out.entries.len() - READ_LIMIT);
            out.truncated = true;
        }
        out
    }

    /// The repositories that have a timeline.
    pub fn repos(&self) -> Vec<String> {
        fs::read_dir(&self.dir)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|f| {
                let name = f.file_name().into_string().ok()?;
                let repo = name.strip_suffix(".jsonl")?;
                valid(repo).then(|| repo.to_owned())
            })
            .collect()
    }

    /// Delete one repository's timeline.
    pub fn clear(&self, repo: &str) -> Result<(), String> {
        match fs::remove_file(self.file(repo)?) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                Err("The timeline could not be deleted".into())
            }
            _ => Ok(()),
        }
    }
}

/// Keep the newest half of the file: a temporary file, then rename.
fn compact(file: &Path) -> Result<(), String> {
    let text = fs::read(file).map_err(|_| "Cannot read the timeline")?;
    let keep_from = text.len().saturating_sub((MAX_BYTES / 2) as usize);
    let start = text[keep_from..]
        .iter()
        .position(|&b| b == b'\n')
        .map_or(text.len(), |i| keep_from + i + 1);
    let tmp = file.with_extension("jsonl.tmp");
    let mut options = OpenOptions::new();
    options.create(true).write(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options
        .open(&tmp)
        .and_then(|mut f| f.write_all(&text[start..]))
        .map_err(|_| "Cannot compact the timeline")?;
    fs::rename(&tmp, file).map_err(|_| "Cannot compact the timeline".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    const REPO: &str = "r0123456789abcdef";

    fn entry(at: u64, summary: &str) -> Entry {
        Entry::new(
            at,
            "Check",
            "check-ended",
            "Passed",
            "informational",
            "You",
            Source::Observed,
            summary,
        )
    }

    #[test]
    fn appends_and_reads_back_in_order() {
        let dir = tempfile::tempdir().unwrap();
        let t = Timeline::new(dir.path().join("timeline"));
        assert!(t.read(REPO).entries.is_empty(), "missing file is empty");
        t.append(REPO, &entry(1, "npm test")).unwrap();
        t.append(REPO, &entry(2, "cargo test").path(Some("src/a.rs")).run(7))
            .unwrap();
        let r = t.read(REPO);
        assert_eq!(r.entries.len(), 2);
        assert_eq!(r.entries[1].path.as_deref(), Some("src/a.rs"));
        assert_eq!(r.entries[1].run, Some(7));
        assert_eq!(r.entries[0].summary, "npm test");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(dir.path().join("timeline").join(format!("{REPO}.jsonl")))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o077, 0, "owner-only");
        }
        t.clear(REPO).unwrap();
        assert!(t.read(REPO).entries.is_empty());
        t.clear(REPO).unwrap();
    }

    #[test]
    fn credentials_are_withheld_and_text_is_shortened() {
        let e = entry(1, "export API_KEY=abcd1234abcd1234abcd1234");
        assert_eq!(e.summary, "[withheld: looks sensitive]");
        let long = "x ".repeat(400);
        assert!(entry(1, &long).summary.chars().count() <= SUMMARY + 1);
        assert_eq!(entry(1, "a\n  b").summary, "a b");
        assert_eq!(
            entry(1, "s")
                .path(Some("token=abcd1234abcd1234abcd1234"))
                .path,
            None
        );
    }

    #[test]
    fn only_repository_keys_name_files() {
        let dir = tempfile::tempdir().unwrap();
        let t = Timeline::new(dir.path().to_path_buf());
        for bad in [
            "../escape",
            "r0123",
            "x0123456789abcdef",
            "r0123456789abcdeg",
        ] {
            assert!(t.append(bad, &entry(1, "x")).is_err(), "{bad}");
        }
    }

    #[test]
    fn unreadable_lines_are_skipped_not_fatal() {
        let dir = tempfile::tempdir().unwrap();
        let t = Timeline::new(dir.path().to_path_buf());
        t.append(REPO, &entry(1, "one")).unwrap();
        let file = dir.path().join(format!("{REPO}.jsonl"));
        let mut text = fs::read_to_string(&file).unwrap();
        text.push_str("{broken\n");
        fs::write(&file, text).unwrap();
        t.append(REPO, &entry(2, "two")).unwrap();
        let r = t.read(REPO);
        assert_eq!((r.entries.len(), r.skipped), (2, 1));
    }

    #[test]
    fn a_full_file_keeps_its_newest_entries() {
        let dir = tempfile::tempdir().unwrap();
        let t = Timeline::new(dir.path().to_path_buf());
        let body = "y".repeat(200);
        let mut n = 0;
        while fs::metadata(dir.path().join(format!("{REPO}.jsonl")))
            .map(|m| m.len())
            .unwrap_or(0)
            < MAX_BYTES / 2
            || n < 30_000
        {
            n += 1;
            t.append(REPO, &entry(n, &body)).unwrap();
        }
        let size = fs::metadata(dir.path().join(format!("{REPO}.jsonl")))
            .unwrap()
            .len();
        assert!(size <= MAX_BYTES, "{size}");
        let r = t.read(REPO);
        assert_eq!(r.skipped, 0, "compaction cuts on a line boundary");
        assert_eq!(r.entries.last().unwrap().at_ms, n, "newest kept");
        assert!(r.entries.first().unwrap().at_ms > 1, "oldest dropped");
    }
}
