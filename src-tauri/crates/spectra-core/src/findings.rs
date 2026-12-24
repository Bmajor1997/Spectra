//! Open security findings of a repository, kept between launches.
//!
//! What a security scanner reported (see [`crate::scanners`]) stays open until the same command, run again
//! to its end, prints a report without it. Nothing else closes a finding: not a dismissal, not a scan that was
//! stopped or failed, not one that was cut off, and not output that is no report.
//!
//! One file per repository, `findings/<repository key>.json`, holding the last result of each scan command. The
//! text of a finding was already shortened and checked for credentials when the report was read.
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;

use crate::diagnostics::{Diagnostic, MAX_DIAGNOSTICS};

/// Scan commands remembered per repository, the latest first.
const MAX_SCANS: usize = 16;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    #[serde(flatten)]
    pub finding: Diagnostic,
    /// When it was first reported; it keeps this for as long as it is open.
    pub since_ms: u64,
}

/// What one scan command last reported.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Scan {
    pub command: String,
    pub tool: String,
    pub at_ms: u64,
    pub findings: Vec<Found>,
}

/// A scan that ran to its end.
pub struct Ended<'a> {
    pub command: &'a str,
    pub tool: &'a str,
    pub at_ms: u64,
    pub findings: &'a [Diagnostic],
    /// Output was cut off: what it does not name may still be there.
    pub incomplete: bool,
}

/// What a scan changed.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Change {
    pub opened: Vec<Diagnostic>,
    pub closed: Vec<Diagnostic>,
}

/// The same finding in two scans: a line that moved does not make it a new one.
fn same(d: &Diagnostic) -> (&str, Option<&str>, &str) {
    (&d.path, d.code.as_deref(), &d.message)
}

/// Put a finished scan into `scans`.
pub fn merge(scans: &mut Vec<Scan>, e: &Ended) -> Change {
    let before = scans
        .iter()
        .position(|s| s.command == e.command)
        .map(|i| scans.remove(i).findings)
        .unwrap_or_default();
    // By what they are, in order: two alike in one file are two findings.
    let mut known: HashMap<_, std::collections::VecDeque<&Found>> = HashMap::new();
    for f in &before {
        known.entry(same(&f.finding)).or_default().push_back(f);
    }
    let mut change = Change::default();
    let mut findings: Vec<Found> = Vec::new();
    for d in e.findings.iter().filter(|d| d.security) {
        let old = known.get_mut(&same(d)).and_then(|q| q.pop_front());
        if old.is_none() {
            change.opened.push(d.clone());
        }
        findings.push(Found {
            finding: d.clone(),
            since_ms: old.map_or(e.at_ms, |f| f.since_ms),
        });
    }
    let gone = known.into_values().flatten().cloned();
    if e.incomplete {
        findings.extend(gone);
    } else {
        change.closed = gone.map(|f| f.finding).collect();
        change.closed.sort_by(|a, b| same(a).cmp(&same(b)));
    }
    findings.truncate(MAX_DIAGNOSTICS);
    scans.insert(
        0,
        Scan {
            command: e.command.to_owned(),
            tool: e.tool.to_owned(),
            at_ms: e.at_ms,
            findings,
        },
    );
    // Never one with open findings: forgetting is not a resolution.
    while scans.len() > MAX_SCANS {
        match scans.iter().rposition(|s| s.findings.is_empty()) {
            Some(i) => scans.remove(i),
            None => break,
        };
    }
    change
}

pub struct Findings {
    dir: PathBuf,
    /// Those the disk did not take: open in this launch all the same.
    unsaved: Mutex<HashMap<String, Vec<Scan>>>,
}

impl Findings {
    pub fn new(dir: PathBuf) -> Self {
        Findings {
            dir,
            unsaved: Mutex::default(),
        }
    }

    fn file(&self, repo: &str) -> Result<PathBuf, String> {
        if !crate::timeline::valid(repo) {
            return Err("Not a repository key".into());
        }
        Ok(self.dir.join(format!("{repo}.json")))
    }

    /// The last result of each scan. An error when there is a file that cannot be read: that is not "none".
    pub fn read(&self, repo: &str) -> Result<Vec<Scan>, String> {
        if let Some(scans) = self.unsaved.lock().ok().and_then(|u| u.get(repo).cloned()) {
            return Ok(scans);
        }
        let unreadable = || "The saved security findings could not be read".to_owned();
        match fs::read(self.file(repo)?) {
            Ok(b) => serde_json::from_slice(&b).map_err(|_| unreadable()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
            Err(_) => Err(unreadable()),
        }
    }

    pub fn record(&self, repo: &str, e: &Ended) -> Result<Change, String> {
        let file = self.file(repo)?;
        let mut scans = match self.read(repo) {
            Ok(s) => s,
            // Damaged: kept aside, and what is known now takes its place.
            Err(_) if fs::read(&file).is_ok() => {
                let _ = fs::rename(&file, file.with_extension("json.unreadable"));
                vec![]
            }
            // It may be read again later, so it is not written over.
            Err(e) => return Err(e),
        };
        let change = merge(&mut scans, e);
        let saved = self.save(&file, &scans).is_ok();
        if let Ok(mut u) = self.unsaved.lock() {
            if saved {
                u.remove(repo);
            } else {
                u.insert(repo.to_owned(), scans);
            }
        }
        Ok(change)
    }

    fn save(&self, file: &std::path::Path, scans: &[Scan]) -> std::io::Result<()> {
        fs::create_dir_all(&self.dir)?;
        let text = serde_json::to_vec(scans)?;
        let tmp = file.with_extension("json.tmp");
        let mut options = OpenOptions::new();
        options.create(true).write(true).truncate(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        options
            .open(&tmp)
            .and_then(|mut f| f.write_all(&text))
            .and_then(|()| fs::rename(&tmp, file))
    }

    /// For a worktree that no longer exists.
    pub fn forget(&self, repo: &str) {
        if let Ok(mut u) = self.unsaved.lock() {
            u.remove(repo);
        }
        if let Ok(f) = self.file(repo) {
            let _ = fs::remove_file(f);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::diagnostics::{Risk, Severity};

    const REPO: &str = "r0123456789abcdef";

    fn found(path: &str, line: u32, message: &str) -> Diagnostic {
        Diagnostic {
            path: path.into(),
            line: Some(line),
            column: None,
            severity: Severity::Error,
            message: message.into(),
            code: Some("Test: rule".into()),
            security: true,
            risk: Some(Risk::High),
        }
    }
    fn ended<'a>(at_ms: u64, findings: &'a [Diagnostic], incomplete: bool) -> Ended<'a> {
        Ended {
            command: "scan",
            tool: "Test",
            at_ms,
            findings,
            incomplete,
        }
    }

    #[test]
    fn findings_stay_open_until_a_whole_report_no_longer_has_them() {
        let dir = tempfile::tempdir().unwrap();
        let store = Findings::new(dir.path().join("findings"));
        assert_eq!(store.read(REPO), Ok(vec![]));
        let (a, b) = (found("a.py", 1, "one"), found("b.py", 2, "two"));
        let first = store
            .record(REPO, &ended(10, &[a.clone(), b.clone()], false))
            .unwrap();
        assert_eq!((first.opened.len(), first.closed.len()), (2, 0));

        // Another launch, and a cut-off report that names only one of them, at another line.
        let store = Findings::new(dir.path().join("findings"));
        let moved = found("a.py", 9, "one");
        let cut = store
            .record(REPO, &ended(20, std::slice::from_ref(&moved), true))
            .unwrap();
        assert_eq!(cut, Change::default());
        let scans = store.read(REPO).unwrap();
        assert_eq!(scans[0].findings.len(), 2);
        assert_eq!((scans[0].at_ms, scans[0].findings[0].since_ms), (20, 10));
        assert_eq!(scans[0].findings[0].finding.line, Some(9));

        // A whole one closes what it does not name.
        let fixed = store.record(REPO, &ended(30, &[moved], false)).unwrap();
        assert_eq!(fixed.closed, vec![b]);
        // Another command says nothing about this one's findings.
        let other = Ended {
            command: "other",
            ..ended(40, &[], false)
        };
        assert_eq!(store.record(REPO, &other).unwrap(), Change::default());
        assert_eq!(
            store
                .read(REPO)
                .unwrap()
                .iter()
                .map(|s| s.findings.len())
                .sum::<usize>(),
            1
        );
    }

    #[test]
    fn an_unreadable_file_is_an_error_not_none() {
        let dir = tempfile::tempdir().unwrap();
        let store = Findings::new(dir.path().to_owned());
        fs::write(dir.path().join(format!("{REPO}.json")), "{").unwrap();
        assert!(store.read(REPO).is_err());
        assert!(store.read("../etc").is_err());
    }

    #[test]
    fn findings_the_disk_does_not_take_are_open_all_the_same() {
        let dir = tempfile::tempdir().unwrap();
        // A file where the folder should be.
        let store = Findings::new(dir.path().join("findings"));
        fs::write(dir.path().join("findings"), "").unwrap();
        let a = found("a.py", 1, "one");
        store.save(&store.file(REPO).unwrap(), &[]).unwrap_err();
        store.unsaved.lock().unwrap().insert(REPO.into(), vec![]);
        let c = store
            .record(REPO, &ended(1, std::slice::from_ref(&a), false))
            .unwrap();
        assert_eq!(c.opened, vec![a]);
        assert_eq!(store.read(REPO).unwrap()[0].findings.len(), 1);
        // The disk is back: the next scan saves them.
        fs::remove_file(dir.path().join("findings")).unwrap();
        store.record(REPO, &ended(2, &[], true)).unwrap();
        let again = Findings::new(dir.path().join("findings"));
        assert_eq!(again.read(REPO).unwrap()[0].findings.len(), 1);
    }

    #[test]
    fn a_damaged_file_is_kept_aside() {
        let dir = tempfile::tempdir().unwrap();
        let store = Findings::new(dir.path().to_owned());
        fs::write(dir.path().join(format!("{REPO}.json")), "{").unwrap();
        store.record(REPO, &ended(1, &[], false)).unwrap();
        assert_eq!(store.read(REPO).unwrap().len(), 1);
        assert!(dir.path().join(format!("{REPO}.json.unreadable")).exists());
    }

    #[test]
    fn a_scan_with_open_findings_is_never_forgotten() {
        let mut scans = vec![];
        merge(&mut scans, &ended(1, &[found("a.py", 1, "one")], false));
        for i in 0..40 {
            let command = format!("clean {i}");
            merge(
                &mut scans,
                &Ended {
                    command: &command,
                    ..ended(2 + i, &[], false)
                },
            );
        }
        assert_eq!(scans.len(), MAX_SCANS);
        assert!(scans.iter().any(|s| s.command == "scan"));
    }
}
