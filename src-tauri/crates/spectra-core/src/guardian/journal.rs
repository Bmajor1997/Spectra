//! SHA-256 linked local receipts. No prompt, file name, output or command text.
//!
//! The chain's latest hash is also written next to the log
//! (`guardian-v2.head`). Both files can be rewritten together by anyone with
//! the same file access, so [`Checkpoint`] lets the desktop app keep a copy of
//! the record count and hash in the operating system's key store and check
//! later that the chain still passes through it.
use super::digest;
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

const SEGMENT: u64 = 1024 * 1024;
const MAX_ARCHIVES: usize = 8;
/// Receipts kept in memory for Audit History.
const RECENT: usize = 200;

/// A point in the chain: the hash after `records` receipts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Checkpoint {
    pub records: u64,
    pub head: String,
}

const CHECKPOINT_TAG: &str = "spectra-audit-1";

impl Checkpoint {
    pub fn encode(&self) -> String {
        format!("{CHECKPOINT_TAG} {} {}", self.records, self.head)
    }

    pub fn decode(text: &str) -> Option<Self> {
        let mut f = text.split(' ');
        let (tag, records, head) = (f.next()?, f.next()?, f.next()?);
        let records: u64 = records.parse().ok()?;
        let valid = tag == CHECKPOINT_TAG
            && f.next().is_none()
            && records > 0
            && head.len() == 64
            && head.bytes().all(|b| b.is_ascii_hexdigit());
        valid.then(|| Self {
            records,
            head: head.to_owned(),
        })
    }
}

/// How the chain compares with a checkpoint taken earlier.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Passes {
    /// The chain still has that hash at that record.
    Yes,
    /// The chain has fewer records than when the checkpoint was taken.
    Shorter,
    /// The chain has a different hash at that record: it was rewritten.
    Differs,
}

#[derive(Default)]
pub struct Journal {
    path: Option<PathBuf>,
    head: String,
    length: u64,
    /// Receipts in the chain, archives included.
    count: u64,
    archives: usize,
    recent: Vec<String>,
    holds: std::collections::HashSet<String>,
    /// This session's readable feed (memory only; see [`super::activity`]).
    pub feed: super::activity::Feed,
    /// The persistent activity timeline (readable text, per repository); set
    /// when the journal opens. Events that name no repository are not
    /// added, except a stop of all agents and its end, which concern every one.
    pub timeline: Option<crate::timeline::Timeline>,
}
impl Journal {
    pub fn held(&self, repo: &str) -> bool {
        self.holds.contains(&digest(repo))
    }
    fn apply(&mut self, receipt: &str) {
        let mut fields = receipt.split_whitespace().skip(1);
        match (fields.next(), fields.next()) {
            (Some("hold-high"), Some(key)) => {
                self.holds.insert(key.to_owned());
            }
            (Some("release-hold"), Some(key)) => {
                self.holds.remove(key);
            }
            _ => {}
        }
    }
    fn checkpoint(dir: &Path, head: &str) -> Result<(), String> {
        let mut tmp =
            tempfile::NamedTempFile::new_in(dir).map_err(|_| "Cannot stage audit head")?;
        tmp.write_all(head.as_bytes())
            .and_then(|_| tmp.as_file().sync_all())
            .map_err(|_| "Cannot sync audit head")?;
        tmp.persist(dir.join("guardian-v2.head"))
            .map_err(|_| "Cannot commit audit head")?;
        Ok(())
    }
    pub fn recent(&self) -> &[String] {
        &self.recent
    }
    pub fn open(&mut self, dir: &Path) -> Result<(), String> {
        self.open_at(dir, None).map(|_| ())
    }

    /// [`open`](Self::open), and whether the chain passes through `at`, from
    /// the same read of the files (`None` when no checkpoint is given).
    pub fn open_at(
        &mut self,
        dir: &Path,
        at: Option<&Checkpoint>,
    ) -> Result<Option<Passes>, String> {
        fs::create_dir_all(dir).map_err(|_| "Audit directory unavailable")?;
        if self.timeline.is_none() {
            self.timeline = Some(crate::timeline::Timeline::new(dir.join("timeline")));
        }
        let path = dir.join("guardian-v1.log");
        let anchor = dir.join("guardian-v2.head");
        let anchored = anchor
            .try_exists()
            .map_err(|_| "Cannot inspect audit anchor")?;
        if anchor.is_symlink()
            || (anchored && !path.is_file())
            || path.is_symlink()
            || dir.is_symlink()
        {
            return Err("Unsafe audit location".into());
        }
        if let Some(old) = &self.path {
            if *old != path || !path.is_file() {
                return Err("Audit log moved or deleted".into());
            }
        }
        let mut options = OpenOptions::new();
        options.append(true).create(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let file = options.open(&path).map_err(|_| "Cannot open audit log")?;
        let length = file
            .metadata()
            .map_err(|_| "Audit metadata unavailable")?
            .len();
        if length > 8 * 1024 * 1024 {
            return Err("Audit storage full. Archive before restarting.".into());
        }
        let (text, archives) = Self::read_chain(dir, &path)?;
        let mut head = String::new();
        if !text.is_empty() && !text.ends_with('\n') {
            return Err("Incomplete audit log".into());
        }
        let mut count = 0;
        let mut passes = at.map(|_| Passes::Shorter);
        for line in text.lines() {
            let (hash, receipt) = line.split_once(' ').ok_or("Broken audit record")?;
            head = digest(format!("{head}:{receipt}"));
            if hash != head {
                return Err("Audit integrity failure".into());
            }
            count += 1;
            if let Some(cp) = at.filter(|cp| cp.records == count) {
                passes = Some(if hash == cp.head {
                    Passes::Yes
                } else {
                    Passes::Differs
                });
            }
        }
        if self.path.is_some() && (length != self.length || self.head != head) {
            return Err("Audit log changed externally".into());
        }
        if anchored {
            if fs::read_to_string(anchor).map_err(|_| "Missing audit head")? != head {
                return Err("Audit head mismatch. Preserve files for recovery.".into());
            }
        } else if self.path.is_some() || text.lines().any(|l| l.contains(" v2-start ")) {
            return Err("Audit anchor removed".into());
        }
        self.holds.clear();
        for line in text.lines() {
            if let Some((_, receipt)) = line.split_once(' ') {
                self.apply(receipt);
            }
        }
        self.recent = text
            .lines()
            .rev()
            .take(RECENT)
            .filter_map(|l| l.split_once(' ').map(|(_, s)| s.to_owned()))
            .collect();
        self.path = Some(path);
        self.head = head;
        self.length = length;
        self.archives = archives;
        self.count = count;
        if !anchored {
            self.append("v2-start", "local")?;
        }
        Ok(passes)
    }

    /// Whether `e`, from [`open`](Self::open), means the files were changed
    /// outside Spectra (as opposed to being unreadable for now).
    pub fn is_tampering(e: &str) -> bool {
        [
            "Unsafe audit location",
            "Audit log moved or deleted",
            "Incomplete audit log",
            "Broken audit record",
            "Audit integrity failure",
            "Audit log changed externally",
            "Audit head mismatch. Preserve files for recovery.",
            "Audit anchor removed",
            "Invalid audit segment",
            "Incomplete archive",
        ]
        .contains(&e)
    }

    /// The archives, oldest first, then the active log; and how many archives.
    fn read_chain(dir: &Path, path: &Path) -> Result<(String, usize), String> {
        let mut text = String::new();
        let mut archives = 0;
        for index in 0..MAX_ARCHIVES {
            let archive = dir.join(format!("guardian-v2-{index}.log"));
            if !archive.try_exists().map_err(|_| "Cannot inspect archive")? {
                continue;
            }
            if index != archives
                || archive.is_symlink()
                || !archive.is_file()
                || fs::metadata(&archive).map_err(|_| "Missing archive")?.len() > 8 * SEGMENT
            {
                return Err("Invalid audit segment".into());
            }
            let block = fs::read_to_string(archive).map_err(|_| "Cannot verify archive")?;
            if !block.ends_with('\n') {
                return Err("Incomplete archive".into());
            }
            text.push_str(&block);
            archives += 1;
        }
        text.push_str(&fs::read_to_string(path).map_err(|_| "Cannot verify audit log")?);
        Ok((text, archives))
    }

    /// The chain's current point, once the journal is open.
    pub fn current(&self) -> Option<Checkpoint> {
        (self.path.is_some() && self.count > 0).then(|| Checkpoint {
            records: self.count,
            head: self.head.clone(),
        })
    }

    fn rotate(&mut self) -> Result<(), String> {
        let path = self.path.as_ref().ok_or("Missing log")?;
        let dir = path.parent().ok_or("Missing audit parent")?;
        if self.archives >= MAX_ARCHIVES {
            return Err("Audit retention full. Preserve all segments.".into());
        }
        let previous = fs::read(path).map_err(|_| "Missing active log")?;
        if path.is_symlink() || previous.len() as u64 != self.length || !previous.ends_with(b"\n") {
            return Err("Changed active log".into());
        }
        let mut sealed =
            tempfile::NamedTempFile::new_in(dir).map_err(|_| "Cannot stage archive")?;
        sealed
            .write_all(&previous)
            .and_then(|_| sealed.as_file().sync_all())
            .map_err(|_| "Cannot sync archive")?;
        sealed
            .persist_noclobber(dir.join(format!("guardian-v2-{}.log", self.archives)))
            .map_err(|_| "Cannot seal archive")?;
        tempfile::NamedTempFile::new_in(dir)
            .map_err(|_| "Cannot create log")?
            .persist(path)
            .map_err(|_| "Cannot rotate log")?;
        self.archives += 1;
        self.length = 0;
        Ok(())
    }
    pub fn append(&mut self, event: &'static str, subject: &str) -> Result<(), String> {
        if self.length >= SEGMENT && event != "v2-start" {
            self.rotate()?;
        }
        let path = self.path.as_ref().ok_or("No audit log")?;
        if path.is_symlink() || self.length >= 8 * 1024 * 1024 {
            return Err("Audit log unavailable or full".into());
        }
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| "Invalid clock")?
            .as_millis();
        let receipt = format!("{now} {event} {}", digest(subject));
        let dir = path.parent().ok_or("Missing audit parent")?;
        if event != "v2-start"
            && fs::read_to_string(dir.join("guardian-v2.head")).map_err(|_| "Missing anchor")?
                != self.head
        {
            return Err("Unexpected audit anchor".into());
        }
        let head = digest(format!("{}:{receipt}", self.head));
        let line = format!("{head} {receipt}\n");
        let mut file = OpenOptions::new()
            .append(true)
            .open(path)
            .map_err(|_| "Cannot append audit")?;
        if file
            .metadata()
            .map_err(|_| "Audit metadata unavailable")?
            .len()
            != self.length
        {
            return Err("Audit size mismatch".into());
        }
        file.write_all(line.as_bytes())
            .and_then(|_| file.sync_data())
            .map_err(|_| "Audit write failure")?;
        Self::checkpoint(dir, &head)?;
        self.apply(&receipt);
        self.head = head;
        self.length += line.len() as u64;
        self.count += 1;
        self.recent.insert(0, receipt);
        self.recent.truncate(RECENT);
        self.feed.push(now, event, subject);
        if let (Some(timeline), Some(a)) = (&self.timeline, self.feed.last()) {
            if let Some(repo) = &a.repo {
                // Best effort: the sealed receipt above is the authoritative record.
                let _ = timeline.append(repo, &super::activity::to_entry(a));
            } else if matches!(event, "global-pause" | "resume-consent") {
                for repo in timeline.repos() {
                    let _ = timeline.append(&repo, &super::activity::to_entry(a));
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_stop_of_all_agents_is_in_every_timeline() {
        let dir = tempfile::tempdir().unwrap();
        let mut j = Journal::default();
        j.open(dir.path()).unwrap();
        let (a, b) = ("r0123456789abcdef", "rfedcba9876543210");
        j.append("worktree-paused", a).unwrap();
        j.append("worktree-paused", b).unwrap();
        j.append("global-pause", "all").unwrap();
        j.append("resume-consent", "all").unwrap();
        let t = j.timeline.as_ref().unwrap();
        for repo in [a, b] {
            let events: Vec<_> = t.read(repo).entries.into_iter().map(|e| e.event).collect();
            assert_eq!(
                events,
                ["worktree-paused", "global-pause", "resume-consent"]
            );
        }
        assert_eq!(t.repos().len(), 2);
    }

    #[test]
    fn sealed_history_replays_holds_and_cannot_disappear() {
        let dir = tempfile::tempdir().unwrap();
        let mut j = Journal::default();
        j.open(dir.path()).unwrap();
        j.append("hold-high", "project").unwrap();
        j.rotate().unwrap();
        j.append("blocked", "other").unwrap();
        let mut restored = Journal::default();
        restored.open(dir.path()).unwrap();
        assert!(restored.held("project"));
        fs::remove_file(dir.path().join("guardian-v2-0.log")).unwrap();
        assert!(Journal::default().open(dir.path()).is_err());
    }
}
