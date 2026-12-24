//! Open security findings of a repository, kept between launches.
//!
//! What a security scanner reported (see [`crate::scanners`]) stays open until the same command, run again
//! to its end, prints a report without it. Nothing else closes a finding: not a dismissal, not a scan that was
//! stopped or failed, not one that was cut off, not a result that names no file here, and not output that is no
//! report.
//!
//! One file per repository, `findings/<repository key>.json`, holding the last result of each scan command. The
//! text of a finding was already shortened and checked for credentials when the report was read.
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;

use crate::diagnostics::{Diagnostic, MAX_DIAGNOSTICS};
use crate::scanners::Unplaced;

/// Scan commands remembered per repository, the latest first.
const MAX_SCANS: usize = 16;
/// Findings kept for one command. Only reports that were cut off, one after the other, come to so many.
const MAX_KEPT: usize = 5 * MAX_DIAGNOSTICS;
/// Openings written to the timeline for each scan: a first scan can have thousands.
const NOTED: usize = 200;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    #[serde(flatten)]
    pub finding: Diagnostic,
    /// When it was first reported; it keeps this for as long as it is open.
    pub since_ms: u64,
    /// The text its opening has in the timeline: its end belongs there too, under the same.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    noted: Option<String>,
}

fn is_zero(n: &usize) -> bool {
    *n == 0
}

/// What one scan command last reported.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Scan {
    pub command: String,
    pub tool: String,
    pub at_ms: u64,
    pub findings: Vec<Found>,
    /// The report was cut off or the scanner failed: there may be more.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub incomplete: bool,
    /// Results that name no file of this repository.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub unplaced: usize,
    /// The least serious ones past the most that are kept.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub left_out: usize,
}

/// A scan that ran to its end.
pub struct Ended<'a> {
    pub command: &'a str,
    pub tool: &'a str,
    pub at_ms: u64,
    pub findings: &'a [Diagnostic],
    /// Results that name no file of this repository: one that is open here may be among them.
    pub unplaced: &'a [Unplaced],
    /// Output was cut off or the scanner failed: what it does not name may still be there.
    pub incomplete: bool,
}

/// What a scan changed, for the timeline: the most serious openings, and the end of those that were written there.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Change {
    pub opened: Vec<Diagnostic>,
    pub closed: Vec<Diagnostic>,
    /// Opened and closed without being listed.
    pub opened_more: usize,
    pub closed_more: usize,
}

impl Change {
    fn add(&mut self, later: Change) {
        self.opened.extend(later.opened);
        self.closed.extend(later.closed);
        self.opened_more += later.opened_more;
        self.closed_more += later.closed_more;
    }
}

/// What a finding is about, whatever else its text says. For npm audit that is the package: the rest of the text, and
/// the severity in the code, change when an advisory or a fix is published.
fn about<'a>(code: Option<&'a str>, message: &'a str) -> (Option<&'a str>, &'a str) {
    match code {
        Some(c) if c.starts_with("npm audit") => {
            (Some("npm audit"), message.split(' ').next().unwrap_or(""))
        }
        _ => (code, message),
    }
}

/// The same finding in two scans: a line that moved does not make it a new one.
fn same(d: &Diagnostic) -> (&str, (Option<&str>, &str)) {
    (&d.path, about(d.code.as_deref(), &d.message))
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
    let mut fresh: Vec<usize> = Vec::new();
    for d in e.findings.iter().filter(|d| d.security) {
        let old = known.get_mut(&same(d)).and_then(|q| q.pop_front());
        if old.is_none() {
            fresh.push(findings.len());
        }
        findings.push(Found {
            finding: d.clone(),
            since_ms: old.map_or(e.at_ms, |f| f.since_ms),
            noted: old.and_then(|f| f.noted.clone()),
        });
    }
    fresh.sort_by_key(|i| std::cmp::Reverse(findings[*i].finding.risk));
    for i in fresh.iter().take(NOTED) {
        findings[*i].noted = Some(findings[*i].finding.message.clone());
        change.opened.push(findings[*i].finding.clone());
    }
    change.opened_more = fresh.len().saturating_sub(NOTED);
    let elsewhere: HashSet<(Option<&str>, &str)> = e
        .unplaced
        .iter()
        .map(|u| about(u.code.as_deref(), &u.message))
        .collect();
    let mut gone: Vec<Found> = known.into_values().flatten().cloned().collect();
    gone.sort_by(|a, b| same(&a.finding).cmp(&same(&b.finding)));
    let mut left_out = 0;
    for f in gone {
        if e.incomplete || elsewhere.contains(&same(&f.finding).1) {
            findings.push(f);
        } else if let Some(message) = f.noted {
            change.closed.push(Diagnostic {
                message,
                ..f.finding
            });
        } else {
            change.closed_more += 1;
        }
    }
    if findings.len() > MAX_KEPT {
        findings.sort_by_key(|f| std::cmp::Reverse(f.finding.risk));
        left_out = findings.len() - MAX_KEPT;
        findings.truncate(MAX_KEPT);
    }
    scans.insert(
        0,
        Scan {
            command: e.command.to_owned(),
            tool: e.tool.to_owned(),
            at_ms: e.at_ms,
            findings,
            incomplete: e.incomplete,
            unplaced: e.unplaced.len(),
            left_out,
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
    /// Scans that ended while the file could not be read: put into it once it can be.
    waiting: Mutex<HashMap<String, Vec<Scan>>>,
}

/// Put scans that waited for the file into what it holds, as if they ended now.
fn catch_up(scans: &mut Vec<Scan>, waiting: &[Scan]) -> Change {
    let mut change = Change::default();
    for s in waiting.iter().rev() {
        let findings: Vec<Diagnostic> = s.findings.iter().map(|f| f.finding.clone()).collect();
        change.add(merge(
            scans,
            &Ended {
                command: &s.command,
                tool: &s.tool,
                at_ms: s.at_ms,
                findings: &findings,
                unplaced: &[],
                incomplete: s.incomplete || s.unplaced > 0,
            },
        ));
        scans[0].incomplete = s.incomplete;
        scans[0].unplaced = s.unplaced;
    }
    change
}

/// Why the saved findings are not known.
#[derive(Debug, PartialEq, Eq)]
enum Unread {
    /// Not now: another program may hold the file, or the disk is away.
    Later,
    /// It is damaged. These scans in it can still be read.
    Damaged(Vec<Scan>),
}

const UNREADABLE: &str = "The saved security findings could not be read";

impl Findings {
    pub fn new(dir: PathBuf) -> Self {
        Findings {
            dir,
            unsaved: Mutex::default(),
            waiting: Mutex::default(),
        }
    }

    fn file(&self, repo: &str) -> Result<PathBuf, String> {
        if !crate::timeline::valid(repo) {
            return Err("Not a repository key".into());
        }
        Ok(self.dir.join(format!("{repo}.json")))
    }

    /// The last result of each scan, and why there may be more: a file that cannot be read is not "none". See `lost`.
    pub fn known(&self, repo: &str) -> (Vec<Scan>, Option<String>) {
        let waiting = self.waiting.lock().ok().and_then(|w| w.get(repo).cloned());
        let waiting = waiting.unwrap_or_default();
        match self.read(repo) {
            Ok(mut scans) => {
                catch_up(&mut scans, &waiting);
                (scans, None)
            }
            Err(Unread::Damaged(mut scans)) => {
                catch_up(&mut scans, &waiting);
                (scans, Some(UNREADABLE.into()))
            }
            Err(Unread::Later) => (waiting, Some(UNREADABLE.into())),
        }
    }

    /// Where a damaged file is put.
    fn aside(&self, repo: &str) -> Result<PathBuf, String> {
        Ok(self.file(repo)?.with_extension("json.unreadable"))
    }

    /// Findings were lost with a damaged file, and nobody has said that the scans were run again. Only they can tell:
    /// which commands were in it is lost too.
    pub fn lost(&self, repo: &str) -> bool {
        // One that cannot be looked for may be there.
        self.aside(repo)
            .is_ok_and(|f| f.try_exists().unwrap_or(true))
    }

    /// The scans whose findings were lost have been run again. The damaged file stays, under another name.
    pub fn accept_loss(&self, repo: &str) -> Result<(), String> {
        let from = self.aside(repo)?;
        match fs::rename(&from, from.with_extension("damaged")) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        }
    }

    /// The scanner behind a command that gave a report before.
    pub fn tool(&self, repo: &str, command: &str) -> Option<String> {
        let (scans, _) = self.known(repo);
        scans
            .into_iter()
            .find(|s| s.command == command)
            .map(|s| s.tool)
    }

    /// What is saved. An error when there is a file that cannot be read: that is not "none".
    fn read(&self, repo: &str) -> Result<Vec<Scan>, Unread> {
        if let Some(scans) = self.unsaved.lock().ok().and_then(|u| u.get(repo).cloned()) {
            return Ok(scans);
        }
        match fs::read(self.file(repo).map_err(|_| Unread::Later)?) {
            Ok(b) => serde_json::from_slice(&b).map_err(|_| {
                let each: Vec<serde_json::Value> = serde_json::from_slice(&b).unwrap_or_default();
                Unread::Damaged(
                    each.into_iter()
                        .filter_map(|s| serde_json::from_value(s).ok())
                        .collect(),
                )
            }),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
            Err(_) => Err(Unread::Later),
        }
    }

    pub fn record(&self, repo: &str, e: &Ended) -> Result<Change, String> {
        let file = self.file(repo)?;
        let mut scans = match self.read(repo) {
            Ok(s) => s,
            // Kept aside, where it says that findings were lost, and what is known now takes its place.
            Err(Unread::Damaged(rest)) if fs::rename(&file, self.aside(repo)?).is_ok() => rest,
            // It may be read again later, so it is not written over. What it has is not known, so neither is
            // what is new: that is told when it can be read.
            Err(_) => {
                let mut waiting = self.waiting.lock().unwrap_or_else(|p| p.into_inner());
                merge(waiting.entry(repo.to_owned()).or_default(), e);
                return Ok(Change::default());
            }
        };
        let waiting = self.waiting.lock().ok().and_then(|mut w| w.remove(repo));
        let mut change = catch_up(&mut scans, &waiting.unwrap_or_default());
        change.add(merge(&mut scans, e));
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
        if let Ok(mut w) = self.waiting.lock() {
            w.remove(repo);
        }
        if let (Ok(f), Ok(a)) = (self.file(repo), self.aside(repo)) {
            for f in [f, a.with_extension("damaged"), a] {
                let _ = fs::remove_file(f);
            }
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
            advice: None,
        }
    }
    fn ended<'a>(at_ms: u64, findings: &'a [Diagnostic], incomplete: bool) -> Ended<'a> {
        Ended {
            command: "scan",
            tool: "Test",
            at_ms,
            findings,
            unplaced: &[],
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
        assert!(store.known(REPO).1.is_some());
        assert!(store.known("../etc").1.is_some());
    }

    #[test]
    fn findings_lost_with_a_damaged_file_are_said_until_the_scans_were_run_again() {
        let dir = tempfile::tempdir().unwrap();
        let store = Findings::new(dir.path().to_owned());
        let a = found("a.py", 1, "one");
        store
            .record(REPO, &ended(1, std::slice::from_ref(&a), false))
            .unwrap();
        // One scan of two has something this version does not know.
        let file = store.file(REPO).unwrap();
        let mut saved: Vec<serde_json::Value> =
            serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        let mut other = saved[0].clone();
        other["command"] = "other".into();
        other["findings"][0]["risk"] = "enormous".into();
        saved.push(other);
        fs::write(&file, serde_json::to_vec(&saved).unwrap()).unwrap();
        let (scans, error) = store.known(REPO);
        assert_eq!((scans.len(), error.is_some()), (1, true));
        // A clean scan of another command: what can be read stays open, and it is still said, also after a restart.
        let clean = Ended {
            command: "third",
            ..ended(2, &[], false)
        };
        store.record(REPO, &clean).unwrap();
        let store = Findings::new(dir.path().to_owned());
        let (scans, error) = store.known(REPO);
        assert_eq!(scans.len(), 2);
        assert!(scans.iter().any(|s| s.findings.len() == 1));
        assert_eq!((error, store.lost(REPO)), (None, true));
        store.accept_loss(REPO).unwrap();
        assert!(!store.lost(REPO));
        store.accept_loss(REPO).unwrap();
    }

    #[test]
    fn a_scan_is_kept_while_the_file_cannot_be_read() {
        let dir = tempfile::tempdir().unwrap();
        let store = Findings::new(dir.path().to_owned());
        let (a, b) = (found("a.py", 1, "one"), found("b.py", 1, "two"));
        store
            .record(REPO, &ended(1, std::slice::from_ref(&a), false))
            .unwrap();
        // A folder in its place cannot be read, by any user.
        let file = store.file(REPO).unwrap();
        let away = dir.path().join("away");
        fs::rename(&file, &away).unwrap();
        fs::create_dir(&file).unwrap();
        let c = store
            .record(REPO, &ended(2, std::slice::from_ref(&b), false))
            .unwrap();
        assert_eq!(c, Change::default());
        let (scans, error) = store.known(REPO);
        assert_eq!((scans[0].findings.len(), error.is_some()), (1, true));
        // It can be read again: the scan counts, and what it changed is told with the next one.
        fs::remove_dir(&file).unwrap();
        fs::rename(&away, &file).unwrap();
        let (scans, error) = store.known(REPO);
        assert_eq!((&scans[0].findings[0].finding, error), (&b, None));
        let c = store
            .record(REPO, &ended(3, std::slice::from_ref(&b), false))
            .unwrap();
        assert_eq!((c.opened, c.closed), (vec![b], vec![a]));
        assert_eq!(store.read(REPO).unwrap()[0].findings[0].since_ms, 2);
    }

    #[test]
    fn a_vulnerable_package_is_one_finding_whatever_is_published_about_it() {
        let audit = |level: &str, text: &str| Diagnostic {
            code: Some(format!("npm audit: {level}")),
            ..found("package.json", 1, text)
        };
        let mut scans = vec![];
        let first = audit("high", "lodash <=4: Injection. No fix available");
        let other = audit("high", "deep 1.0.0: Injection. No fix available");
        merge(
            &mut scans,
            &ended(1, &[first.clone(), other.clone()], false),
        );
        let later = audit("critical", "lodash <=4: Injection. Fixed by lodash 5");
        let c = merge(&mut scans, &ended(2, std::slice::from_ref(&later), false));
        assert_eq!((c.opened, c.closed), (vec![], vec![other]));
        assert_eq!(scans[0].findings[0].since_ms, 1);
        assert_eq!(scans[0].findings[0].finding, later);
        // The timeline has its end under the text it has its start.
        let c = merge(&mut scans, &ended(3, &[], false));
        assert_eq!(c.closed[0].message, first.message);
    }

    #[test]
    fn a_result_without_a_place_here_keeps_its_finding_open() {
        let mut scans = vec![];
        let (a, b) = (found("a.py", 1, "one"), found("b.py", 1, "two"));
        merge(&mut scans, &ended(1, &[a.clone(), b.clone()], false));
        let unplaced = [Unplaced {
            code: a.code.clone(),
            message: a.message.clone(),
        }];
        let c = merge(
            &mut scans,
            &Ended {
                unplaced: &unplaced,
                ..ended(2, &[], false)
            },
        );
        assert_eq!(c.closed, vec![b]);
        assert_eq!((scans[0].findings.len(), scans[0].unplaced), (1, 1));
    }

    #[test]
    fn a_cut_off_report_drops_nothing_and_the_timeline_has_both_ends() {
        let mut scans = vec![];
        let mut worst = found("z.py", 1, "worst");
        worst.risk = Some(Risk::Critical);
        merge(&mut scans, &ended(1, std::slice::from_ref(&worst), false));
        let many: Vec<_> = (0..MAX_DIAGNOSTICS)
            .map(|i| found(&format!("{}.py", MAX_DIAGNOSTICS - i), 1, "one"))
            .collect();
        let c = merge(&mut scans, &ended(2, &many, true));
        assert_eq!(scans[0].findings.len(), MAX_DIAGNOSTICS + 1);
        assert_eq!(
            (c.opened.len(), c.opened_more),
            (NOTED, MAX_DIAGNOSTICS - NOTED)
        );
        // Whatever was written as opened is written as closed, and no other.
        let mut opened = c.opened;
        opened.push(worst);
        let c = merge(&mut scans, &ended(3, &[], false));
        assert_eq!(c.closed.len(), opened.len());
        assert!(opened.iter().all(|d| c.closed.contains(d)));
        assert_eq!(c.closed_more, MAX_DIAGNOSTICS - NOTED);
        // Past the most that are kept, the least serious go, and it is said.
        for i in 0..6 {
            let more: Vec<_> = (0..MAX_DIAGNOSTICS)
                .map(|n| found(&format!("{i}/{n}.py"), 1, "one"))
                .collect();
            merge(&mut scans, &ended(4 + i, &more, true));
        }
        assert_eq!(scans[0].findings.len(), MAX_KEPT);
        assert!(scans[0].left_out > 0);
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
