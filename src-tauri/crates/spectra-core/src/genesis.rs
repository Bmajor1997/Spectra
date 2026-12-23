//! Editor Genesis (master brief §12): the repository's files and folders as
//! they are created, changed, renamed and deleted, and the text of each
//! version seen while Spectra runs.
//!
//! There is no operating-system watcher here. [`Genesis::tick`] walks the
//! repository with the indexer's rules (`.gitignore`, default exclusions,
//! the user's index rules), compares size, modification time and a content
//! hash with the previous walk, and records what changed. The caller decides
//! how often to tick. Versions are kept in memory within a byte budget.
//!
//! [`Genesis::saved`] and [`Genesis::restore`] carry the changes and part of
//! the text across launches; [`crate::genesis_store`] keeps them on disk.

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::io::Read;
use std::path::Path;
use std::sync::Arc;
use std::time::SystemTime;

use serde::{Deserialize, Serialize};

use crate::index::{IndexError, IndexOptions, NodeKind, RepoIndex};

/// Files larger than this are compared by size and time only, never read.
pub const HASH_LIMIT: u64 = 1 << 20;
/// Text larger than this is not kept as a version.
pub const TEXT_LIMIT: u64 = 512 << 10;
/// The most changes remembered; older ones are dropped first.
pub const MAX_RECORDS: usize = 5000;
/// The most bytes of version text kept across the repository.
pub const VERSION_BUDGET: usize = 48 << 20;
/// The most bytes of version text saved for the next launch, per repository.
pub const SAVED_BUDGET: usize = 16 << 20;
/// Why a change has no text. Saved notes outside this list are dropped.
const NOTES: [&str; 5] = [
    "too large to keep",
    "not readable",
    "a link",
    "binary",
    "not UTF-8 text",
];

#[derive(Debug, Clone, PartialEq, Eq)]
struct Entry {
    dir: bool,
    size: u64,
    modified: Option<SystemTime>,
    /// Content hash; `None` for folders, links and files over [`HASH_LIMIT`].
    hash: Option<u64>,
}

/// One walk of the repository.
#[derive(Debug, Clone, Default)]
pub struct Snapshot {
    entries: BTreeMap<String, Entry>,
    /// The walk stopped at its entry limit, so changes beyond it are not seen.
    pub truncated: bool,
}

impl Snapshot {
    /// Walk `root`. Files whose size and modification time are unchanged since
    /// `previous` keep their hash and are not read again.
    pub fn scan(
        root: &Path,
        previous: Option<&Snapshot>,
        max_nodes: usize,
    ) -> Result<Self, IndexError> {
        let index = RepoIndex::build(
            root,
            &IndexOptions {
                max_nodes,
                ..IndexOptions::default()
            },
        )?;
        let mut entries = BTreeMap::new();
        for node in index.nodes.iter().filter(|n| !n.path.is_empty()) {
            let dir = node.kind == NodeKind::Dir;
            let abs = index.root.join(&node.path);
            // Links are listed but never followed or read: they may point outside.
            let meta = std::fs::symlink_metadata(&abs).ok();
            let modified = meta.as_ref().and_then(|m| m.modified().ok());
            let size = if dir {
                0
            } else {
                meta.as_ref().map_or(node.size, |m| m.len())
            };
            let hash = if dir || node.is_symlink || size > HASH_LIMIT {
                None
            } else {
                match previous.and_then(|p| p.entries.get(&node.path)) {
                    Some(e)
                        if !e.dir
                            && e.size == size
                            && e.modified == modified
                            && e.hash.is_some() =>
                    {
                        e.hash
                    }
                    _ => read_limited(&abs, HASH_LIMIT).map(|b| crate::id::fnv1a64(&b)),
                }
            };
            entries.insert(
                node.path.clone(),
                Entry {
                    dir,
                    size,
                    modified,
                    hash,
                },
            );
        }
        Ok(Snapshot {
            entries,
            truncated: index.truncated,
        })
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

fn read_limited(path: &Path, limit: u64) -> Option<Vec<u8>> {
    let mut buf = Vec::new();
    std::fs::File::open(path)
        .ok()?
        .take(limit + 1)
        .read_to_end(&mut buf)
        .ok()?;
    (buf.len() as u64 <= limit).then_some(buf)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChangeKind {
    Created,
    Modified,
    Deleted,
    Renamed,
}

/// A difference between two walks.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub kind: ChangeKind,
    pub path: String,
    /// The old path of a rename.
    pub from: Option<String>,
    pub dir: bool,
    pub size: u64,
}

fn under<'a>(path: &'a str, dir: &str) -> Option<&'a str> {
    path.strip_prefix(dir)?.strip_prefix('/')
}

/// What changed from `before` to `after`, sorted by path.
///
/// A deleted file and a created file with the same content and size are a
/// rename. A folder whose every entry moved to a new folder, under the same
/// names, is reported as one folder rename instead of its contents.
pub fn diff(before: &Snapshot, after: &Snapshot) -> Vec<Change> {
    let (a, b) = (&before.entries, &after.entries);
    let deleted: Vec<&String> = a.keys().filter(|p| !b.contains_key(*p)).collect();
    let created: Vec<&String> = b.keys().filter(|p| !a.contains_key(*p)).collect();
    // Pair files by content: first deleted path with the first created path.
    let mut by_content: HashMap<(u64, u64), VecDeque<&String>> = HashMap::new();
    for p in &created {
        let e = &b[*p];
        if let (false, Some(h)) = (e.dir, e.hash) {
            by_content.entry((h, e.size)).or_default().push_back(p);
        }
    }
    let mut renamed: BTreeMap<&String, &String> = BTreeMap::new(); // from → to
    for p in &deleted {
        let e = &a[*p];
        if let (false, Some(h)) = (e.dir, e.hash) {
            if let Some(to) = by_content
                .get_mut(&(h, e.size))
                .and_then(VecDeque::pop_front)
            {
                renamed.insert(p, to);
            }
        }
    }
    let moved_to: HashSet<&String> = renamed.values().copied().collect();
    // Folder renames: every entry under `from` has its twin under `to`.
    let mut folders: Vec<(&String, &String)> = Vec::new();
    for d in deleted.iter().filter(|p| a[**p].dir) {
        let inside: Vec<&str> = a.keys().filter_map(|p| under(p, d)).collect();
        if inside.is_empty() {
            continue;
        }
        let twin = created.iter().filter(|p| b[**p].dir).find(|to| {
            let there: Vec<&str> = b.keys().filter_map(|p| under(p, to)).collect();
            there.len() == inside.len()
                && inside.iter().all(|rest| {
                    let (old, new) = (format!("{d}/{rest}"), format!("{to}/{rest}"));
                    match (a.get(&old), b.get(&new)) {
                        (Some(x), Some(_)) if x.dir => true,
                        (Some(_), Some(_)) => renamed.get(&old).is_some_and(|t| **t == new),
                        _ => false,
                    }
                })
        });
        if let Some(to) = twin {
            folders.push((d, to));
        }
    }
    // A folder rename inside a renamed folder is covered by the outer one.
    let outer: Vec<(&String, &String)> = folders
        .iter()
        .filter(|(f, _)| !folders.iter().any(|(g, _)| under(f, g).is_some()))
        .copied()
        .collect();
    let covered = |p: &str, side: usize| {
        outer
            .iter()
            .any(|pair| under(p, if side == 0 { pair.0 } else { pair.1 }).is_some())
    };
    let mut out = Vec::new();
    for (from, to) in &outer {
        out.push(Change {
            kind: ChangeKind::Renamed,
            path: (*to).clone(),
            from: Some((*from).clone()),
            dir: true,
            size: 0,
        });
    }
    let in_outer = |p: &String| outer.iter().any(|(f, t)| *f == p || *t == p);
    for p in &deleted {
        if in_outer(p) || covered(p, 0) {
            continue;
        }
        let e = &a[*p];
        match renamed.get(p) {
            Some(to) => out.push(Change {
                kind: ChangeKind::Renamed,
                path: (*to).clone(),
                from: Some((*p).clone()),
                dir: false,
                size: b[*to].size,
            }),
            None => out.push(Change {
                kind: ChangeKind::Deleted,
                path: (*p).clone(),
                from: None,
                dir: e.dir,
                size: e.size,
            }),
        }
    }
    for p in &created {
        if in_outer(p) || covered(p, 1) || moved_to.contains(p) {
            continue;
        }
        let e = &b[*p];
        out.push(Change {
            kind: ChangeKind::Created,
            path: (*p).clone(),
            from: None,
            dir: e.dir,
            size: e.size,
        });
    }
    for (p, e) in b {
        if let Some(old) = a.get(p) {
            let changed = !e.dir
                && !old.dir
                && match (old.hash, e.hash) {
                    (Some(x), Some(y)) => x != y,
                    _ => old.size != e.size || old.modified != e.modified,
                };
            if changed {
                out.push(Change {
                    kind: ChangeKind::Modified,
                    path: p.clone(),
                    from: None,
                    dir: false,
                    size: e.size,
                });
            }
        }
    }
    out.sort_by(|x, y| {
        x.path
            .cmp(&y.path)
            .then((x.kind as u8).cmp(&(y.kind as u8)))
    });
    out
}

/// A change as recorded, with the versions it links.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub seq: u64,
    /// Unix milliseconds when the walk saw it.
    pub at: u64,
    pub kind: ChangeKind,
    pub path: String,
    pub from: Option<String>,
    pub dir: bool,
    pub size: u64,
    /// The text after the change, when kept.
    pub version: Option<u64>,
    /// The text before the change, when Spectra saw it earlier.
    pub previous: Option<u64>,
    /// Why no text was kept: binary, too large, a link, unreadable.
    pub note: Option<&'static str>,
}

/// A [`Record`] as read back; a note outside [`NOTES`] is dropped.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavedRecord {
    seq: u64,
    at: u64,
    kind: ChangeKind,
    path: String,
    from: Option<String>,
    dir: bool,
    size: u64,
    version: Option<u64>,
    previous: Option<u64>,
    note: Option<String>,
}

impl<'de> Deserialize<'de> for Record {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let r = SavedRecord::deserialize(d)?;
        Ok(Record {
            seq: r.seq,
            at: r.at,
            kind: r.kind,
            path: r.path,
            from: r.from,
            dir: r.dir,
            size: r.size,
            version: r.version,
            previous: r.previous,
            note: r.note.and_then(|n| NOTES.into_iter().find(|k| *k == n)),
        })
    }
}

struct Version {
    text: Arc<str>,
    /// Looks like it holds a credential: kept in memory, never saved.
    secret: bool,
}

impl Version {
    fn new(text: String) -> Self {
        let secret = crate::guardian::secret_like(&text);
        Self {
            text: text.into(),
            secret,
        }
    }
}

/// A version's text as saved.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SavedVersion {
    pub id: u64,
    pub text: String,
}

/// What [`Genesis::saved`] keeps for the next launch.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    pub seq: u64,
    pub next_version: u64,
    pub records: Vec<Record>,
    pub versions: Vec<SavedVersion>,
    /// Each file's latest kept version.
    pub latest: Vec<(String, u64)>,
}

/// A saved path is used only if it is already a plain relative path.
fn plain(path: &str) -> bool {
    path.len() <= 4096
        && crate::security::normalize_rel(path).is_ok_and(|p| !p.is_empty() && p == path)
}

/// A repository's Genesis: its last walk, its changes and their versions.
pub struct Genesis {
    snapshot: Option<Snapshot>,
    records: VecDeque<Record>,
    versions: BTreeMap<u64, Version>,
    /// The latest kept version of each path.
    latest: HashMap<String, u64>,
    bytes: usize,
    seq: u64,
    next_version: u64,
    max_nodes: usize,
    budget: usize,
    /// Records up to this seq came from an earlier launch.
    restored_through: u64,
    /// Restored: the first walk drops latest versions the files no longer match.
    check_latest: bool,
}

impl Genesis {
    pub fn new(max_nodes: usize) -> Self {
        Self {
            snapshot: None,
            records: VecDeque::new(),
            versions: BTreeMap::new(),
            latest: HashMap::new(),
            bytes: 0,
            seq: 0,
            next_version: 1,
            max_nodes,
            budget: VERSION_BUDGET,
            restored_through: 0,
            check_latest: false,
        }
    }

    /// The changes and the newest referenced versions, within
    /// [`SAVED_BUDGET`], for the next launch. Text that looks like it holds a
    /// credential is left out; its changes stay, without text.
    pub fn saved(&self) -> Saved {
        let referenced: HashSet<u64> = self
            .records
            .iter()
            .flat_map(|r| [r.version, r.previous])
            .flatten()
            .chain(self.latest.values().copied())
            .collect();
        let mut versions = Vec::new();
        let mut bytes = 0;
        for (id, v) in self.versions.iter().rev() {
            if !referenced.contains(id) || v.secret {
                continue;
            }
            if bytes + v.text.len() > SAVED_BUDGET {
                break;
            }
            bytes += v.text.len();
            versions.push(SavedVersion {
                id: *id,
                text: v.text.to_string(),
            });
        }
        versions.reverse();
        let mut latest: Vec<(String, u64)> = self
            .latest
            .iter()
            .filter(|(_, id)| versions.iter().any(|v| v.id == **id))
            .map(|(p, id)| (p.clone(), *id))
            .collect();
        latest.sort();
        Saved {
            seq: self.seq,
            next_version: self.next_version,
            records: self.records.iter().cloned().collect(),
            versions,
            latest,
        }
    }

    /// A Genesis that continues from `saved`, checked like any input: plain
    /// relative paths only, known notes only, text within the limits. The
    /// first walk starts watching again; changes made in between are not
    /// recorded, and a file's saved text no longer links to its next change
    /// if the file changed in between.
    pub fn restore(saved: Saved, max_nodes: usize) -> Self {
        let mut g = Self::new(max_nodes);
        for v in saved.versions {
            if v.text.len() as u64 > TEXT_LIMIT
                || v.text.contains('\0')
                || g.bytes + v.text.len() > SAVED_BUDGET
                || g.versions.contains_key(&v.id)
            {
                continue;
            }
            g.bytes += v.text.len();
            g.versions.insert(v.id, Version::new(v.text));
        }
        let mut records: Vec<Record> = saved
            .records
            .into_iter()
            .filter(|r| plain(&r.path) && r.from.as_deref().is_none_or(plain))
            .collect();
        records.sort_by_key(|r| r.seq);
        records.dedup_by_key(|r| r.seq);
        let skip = records.len().saturating_sub(MAX_RECORDS);
        g.records = records.into_iter().skip(skip).collect();
        g.latest = saved
            .latest
            .into_iter()
            .filter(|(p, id)| plain(p) && g.versions.contains_key(id))
            .collect();
        let last_seq = g.records.back().map_or(0, |r| r.seq);
        let last_id = g
            .records
            .iter()
            .flat_map(|r| [r.version, r.previous])
            .flatten()
            .chain(g.versions.keys().copied())
            .max()
            .unwrap_or(0);
        g.seq = saved.seq.max(last_seq);
        g.next_version = saved.next_version.max(last_id.saturating_add(1)).max(1);
        g.restored_through = g.seq;
        g.check_latest = true;
        g
    }

    /// Records up to this seq came from an earlier launch (0: none).
    pub fn restored_through(&self) -> u64 {
        self.restored_through
    }

    /// Forget every change and version; watching goes on from the last walk.
    pub fn clear(&mut self) {
        self.records.clear();
        self.versions.clear();
        self.latest.clear();
        self.bytes = 0;
        self.restored_through = 0;
        self.check_latest = false;
    }

    /// After a restore: a file's saved text links to its next change only if
    /// the file still has that text.
    fn drop_stale(&mut self) {
        let Some(snapshot) = &self.snapshot else {
            return;
        };
        let versions = &self.versions;
        self.latest.retain(|path, id| {
            let (Some(e), Some(v)) = (snapshot.entries.get(path), versions.get(id)) else {
                return false;
            };
            !e.dir && e.hash == Some(crate::id::fnv1a64(v.text.as_bytes()))
        });
    }

    /// Whether the last walk stopped at its entry limit.
    pub fn truncated(&self) -> bool {
        self.snapshot.as_ref().is_some_and(|s| s.truncated)
    }

    /// Entries in the last walk.
    pub fn watched(&self) -> usize {
        self.snapshot.as_ref().map_or(0, Snapshot::len)
    }

    /// The most recent `n` records, oldest first.
    pub fn recent(&self, n: usize) -> Vec<Record> {
        self.records
            .iter()
            .skip(self.records.len().saturating_sub(n))
            .cloned()
            .collect()
    }

    /// The text of a version, while it is kept.
    pub fn version(&self, id: u64) -> Option<Arc<str>> {
        self.versions.get(&id).map(|v| v.text.clone())
    }

    /// Walk again and record what changed. The first walk records nothing: it
    /// is where watching starts.
    pub fn tick(&mut self, root: &Path, now_ms: u64) -> Result<Vec<Record>, IndexError> {
        let next = Snapshot::scan(root, self.snapshot.as_ref(), self.max_nodes)?;
        let Some(before) = self.snapshot.replace(next) else {
            if std::mem::take(&mut self.check_latest) {
                self.drop_stale();
            }
            return Ok(Vec::new());
        };
        let changes = diff(&before, self.snapshot.as_ref().expect("just set"));
        let mut out = Vec::with_capacity(changes.len());
        for c in changes {
            self.seq += 1;
            let (mut version, mut previous, mut note) = (None, None, None);
            match c.kind {
                ChangeKind::Created | ChangeKind::Modified if !c.dir => {
                    previous = self.latest.get(&c.path).copied();
                    match self.keep(root, &c.path, c.size) {
                        Ok(id) => version = Some(id),
                        Err(why) => {
                            note = Some(why);
                            self.latest.remove(&c.path);
                        }
                    }
                }
                ChangeKind::Renamed => {
                    let from = c.from.clone().unwrap_or_default();
                    if c.dir {
                        let moved: Vec<(String, u64)> = self
                            .latest
                            .iter()
                            .filter_map(|(p, v)| {
                                under(p, &from).map(|rest| (format!("{}/{rest}", c.path), *v))
                            })
                            .collect();
                        self.latest.retain(|p, _| under(p, &from).is_none());
                        self.latest.extend(moved);
                    } else if let Some(v) = self.latest.remove(&from) {
                        // Same content under a new name: the same version.
                        previous = Some(v);
                        version = Some(v);
                        self.latest.insert(c.path.clone(), v);
                    }
                }
                ChangeKind::Deleted => {
                    if c.dir {
                        self.latest.retain(|p, _| under(p, &c.path).is_none());
                    } else {
                        previous = self.latest.remove(&c.path);
                    }
                }
                _ => {}
            }
            let r = Record {
                seq: self.seq,
                at: now_ms,
                kind: c.kind,
                path: c.path,
                from: c.from,
                dir: c.dir,
                size: c.size,
                version,
                previous,
                note,
            };
            self.records.push_back(r.clone());
            out.push(r);
        }
        while self.records.len() > MAX_RECORDS {
            self.records.pop_front();
        }
        self.evict();
        Ok(out)
    }

    fn keep(&mut self, root: &Path, rel: &str, size: u64) -> Result<u64, &'static str> {
        if size > TEXT_LIMIT {
            return Err("too large to keep");
        }
        let meta = std::fs::symlink_metadata(root.join(rel)).map_err(|_| "not readable")?;
        if meta.file_type().is_symlink() {
            return Err("a link");
        }
        let bytes = read_limited(&root.join(rel), TEXT_LIMIT).ok_or("too large to keep")?;
        if bytes.contains(&0) {
            return Err("binary");
        }
        let text = String::from_utf8(bytes).map_err(|_| "not UTF-8 text")?;
        let id = self.next_version;
        self.next_version += 1;
        self.bytes += text.len();
        self.versions.insert(id, Version::new(text));
        self.latest.insert(rel.to_owned(), id);
        Ok(id)
    }

    /// Drop the oldest versions over the budget: first those that are not a
    /// file's latest, then, if many files changed, the oldest latest ones too.
    /// A dropped latest version stays referenced, so the next change to that
    /// file says its earlier text is no longer kept rather than comparing with
    /// the last commit.
    fn evict(&mut self) {
        if self.bytes <= self.budget {
            return;
        }
        let current: HashSet<u64> = self.latest.values().copied().collect();
        let (old, latest): (Vec<u64>, Vec<u64>) = self
            .versions
            .keys()
            .copied()
            .partition(|id| !current.contains(id));
        for id in old.into_iter().chain(latest) {
            if self.bytes <= self.budget {
                break;
            }
            if let Some(v) = self.versions.remove(&id) {
                self.bytes -= v.text.len();
            }
        }
    }
}

/// The file's text in the last commit, for comparing a file Spectra had not
/// seen change before. `None` when untracked, binary, too large or not text.
pub fn committed(root: &Path, rel: &str) -> Option<String> {
    let rel = crate::security::normalize_rel(rel).ok()?;
    let out = crate::git::git(root)
        // `HEAD:./path` is read from `root`, which can be a folder inside the
        // repository; `HEAD:path` would be read from the repository's top.
        .args(["show", &format!("HEAD:./{rel}")])
        .stderr(std::process::Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() || out.stdout.len() as u64 > TEXT_LIMIT || out.stdout.contains(&0) {
        return None;
    }
    String::from_utf8(out.stdout).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn kinds(changes: &[Record]) -> Vec<(ChangeKind, &str, Option<&str>)> {
        changes
            .iter()
            .map(|c| (c.kind, c.path.as_str(), c.from.as_deref()))
            .collect()
    }

    fn setup() -> (tempfile::TempDir, Genesis) {
        let d = tempfile::tempdir().unwrap();
        fs::create_dir_all(d.path().join("src")).unwrap();
        fs::write(d.path().join("src/main.rs"), "fn main() {}\n").unwrap();
        let mut g = Genesis::new(10_000);
        assert!(
            g.tick(d.path(), 1).unwrap().is_empty(),
            "the first walk is the start"
        );
        (d, g)
    }

    #[test]
    fn creations_edits_and_deletions_are_recorded_with_their_text() {
        let (d, mut g) = setup();
        fs::create_dir_all(d.path().join("src/net")).unwrap();
        fs::write(d.path().join("src/net/http.rs"), "pub fn get() {}\n").unwrap();
        fs::write(
            d.path().join("src/main.rs"),
            "fn main() { println!(\"hi\"); }\n",
        )
        .unwrap();
        let r = g.tick(d.path(), 2).unwrap();
        assert_eq!(
            kinds(&r),
            [
                (ChangeKind::Modified, "src/main.rs", None),
                (ChangeKind::Created, "src/net", None),
                (ChangeKind::Created, "src/net/http.rs", None),
            ]
        );
        // First change of a file seen at the start: no earlier text in this launch.
        assert_eq!(r[0].previous, None);
        assert_eq!(
            &*g.version(r[0].version.unwrap()).unwrap(),
            "fn main() { println!(\"hi\"); }\n"
        );
        assert!(r[1].dir && r[1].version.is_none());

        fs::write(
            d.path().join("src/net/http.rs"),
            "pub fn get() -> u8 { 1 }\n",
        )
        .unwrap();
        let r2 = g.tick(d.path(), 3).unwrap();
        assert_eq!(r2.len(), 1);
        assert_eq!(r2[0].previous, r[2].version, "the version before is linked");

        fs::remove_file(d.path().join("src/net/http.rs")).unwrap();
        let r3 = g.tick(d.path(), 4).unwrap();
        assert_eq!(kinds(&r3), [(ChangeKind::Deleted, "src/net/http.rs", None)]);
        assert_eq!(
            r3[0].previous, r2[0].version,
            "a deletion keeps the last text"
        );
        assert!(
            g.tick(d.path(), 5).unwrap().is_empty(),
            "nothing changed, nothing recorded"
        );
    }

    #[test]
    fn a_moved_file_is_a_rename_and_keeps_its_version() {
        let (d, mut g) = setup();
        fs::write(d.path().join("src/util.rs"), "pub fn one() -> u8 { 1 }\n").unwrap();
        let first = g.tick(d.path(), 2).unwrap();
        fs::rename(
            d.path().join("src/util.rs"),
            d.path().join("src/helpers.rs"),
        )
        .unwrap();
        let r = g.tick(d.path(), 3).unwrap();
        assert_eq!(
            kinds(&r),
            [(ChangeKind::Renamed, "src/helpers.rs", Some("src/util.rs"))]
        );
        assert_eq!(r[0].version, first[0].version);
    }

    #[test]
    fn a_renamed_folder_is_one_change_not_one_per_file() {
        let (d, mut g) = setup();
        fs::create_dir_all(d.path().join("lib/inner")).unwrap();
        fs::write(d.path().join("lib/a.rs"), "a\n").unwrap();
        fs::write(d.path().join("lib/inner/b.rs"), "b\n").unwrap();
        g.tick(d.path(), 2).unwrap();
        fs::rename(d.path().join("lib"), d.path().join("core")).unwrap();
        let r = g.tick(d.path(), 3).unwrap();
        assert_eq!(kinds(&r), [(ChangeKind::Renamed, "core", Some("lib"))]);
        // The files' versions follow the folder.
        fs::write(d.path().join("core/a.rs"), "a2\n").unwrap();
        let r2 = g.tick(d.path(), 4).unwrap();
        assert!(r2[0].previous.is_some(), "{r2:?}");
    }

    #[test]
    fn several_files_written_at_once_are_all_recorded() {
        let (d, mut g) = setup();
        for i in 0..25 {
            fs::write(
                d.path().join(format!("src/m{i:02}.rs")),
                format!("// {i}\n"),
            )
            .unwrap();
        }
        let r = g.tick(d.path(), 2).unwrap();
        assert_eq!(r.len(), 25);
        assert!(r
            .iter()
            .all(|c| c.kind == ChangeKind::Created && c.version.is_some()));
    }

    #[test]
    fn same_content_in_two_new_files_is_not_mistaken_for_a_move() {
        let (d, mut g) = setup();
        fs::write(d.path().join("src/a.txt"), "same\n").unwrap();
        fs::write(d.path().join("src/b.txt"), "same\n").unwrap();
        let r = g.tick(d.path(), 2).unwrap();
        assert!(r.iter().all(|c| c.kind == ChangeKind::Created), "{r:?}");
    }

    #[test]
    fn ignored_binary_large_and_linked_files_are_handled_without_reading_text() {
        let (d, mut g) = setup();
        fs::write(d.path().join(".gitignore"), "*.log\n").unwrap();
        g.tick(d.path(), 2).unwrap();
        fs::write(d.path().join("debug.log"), "noise\n").unwrap();
        fs::create_dir_all(d.path().join("node_modules/x")).unwrap();
        fs::write(d.path().join("node_modules/x/i.js"), "x\n").unwrap();
        fs::write(d.path().join("src/blob.bin"), [0u8, 1, 2]).unwrap();
        fs::write(
            d.path().join("src/big.txt"),
            "x".repeat(TEXT_LIMIT as usize + 1),
        )
        .unwrap();
        let r = g.tick(d.path(), 3).unwrap();
        let notes: Vec<(&str, Option<&str>)> =
            r.iter().map(|c| (c.path.as_str(), c.note)).collect();
        assert_eq!(
            notes,
            [
                ("src/big.txt", Some("too large to keep")),
                ("src/blob.bin", Some("binary"))
            ]
        );
        #[cfg(unix)]
        {
            let outside = tempfile::tempdir().unwrap();
            fs::write(outside.path().join("secret"), "token\n").unwrap();
            std::os::unix::fs::symlink(outside.path().join("secret"), d.path().join("src/link"))
                .unwrap();
            let r = g.tick(d.path(), 4).unwrap();
            assert_eq!(r.len(), 1);
            assert_eq!(
                (r[0].kind, r[0].note),
                (ChangeKind::Created, Some("a link"))
            );
            assert!(r[0].version.is_none(), "a link is never read");
        }
    }

    #[test]
    fn the_committed_text_comes_from_git() {
        let d = tempfile::tempdir().unwrap();
        let run = |args: &[&str]| {
            assert!(std::process::Command::new("git")
                .args(args)
                .current_dir(d.path())
                .env("GIT_CONFIG_GLOBAL", "/dev/null")
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .output()
                .unwrap()
                .status
                .success());
        };
        run(&["init", "-q"]);
        fs::write(d.path().join("a.txt"), "committed\n").unwrap();
        fs::create_dir(d.path().join("app")).unwrap();
        fs::write(d.path().join("app/a.txt"), "the app's\n").unwrap();
        run(&["add", "a.txt", "app/a.txt"]);
        run(&[
            "-c",
            "user.email=t@t",
            "-c",
            "user.name=t",
            "commit",
            "-qm",
            "c",
        ]);
        fs::write(d.path().join("a.txt"), "edited\n").unwrap();
        assert_eq!(committed(d.path(), "a.txt").as_deref(), Some("committed\n"));
        assert_eq!(committed(d.path(), "missing.txt"), None);
        assert_eq!(committed(d.path(), "../a.txt"), None);
        // A folder inside the repository opened as the root: its own file,
        // not the repository's top-level file of the same name.
        assert_eq!(
            committed(&d.path().join("app"), "a.txt").as_deref(),
            Some("the app's\n")
        );
    }

    #[test]
    fn the_budget_holds_when_many_files_change() {
        let d = tempfile::tempdir().unwrap();
        let mut g = Genesis::new(1000);
        g.budget = 4096;
        g.tick(d.path(), 0).unwrap();
        for i in 0..20 {
            fs::write(d.path().join(format!("f{i}.txt")), "x".repeat(1000)).unwrap();
        }
        let first = g.tick(d.path(), 1).unwrap();
        assert!(g.bytes <= 4096, "{} bytes kept", g.bytes);
        // The oldest latest versions went; the newest are kept.
        let kept = first
            .iter()
            .filter(|r| r.version.and_then(|v| g.version(v)).is_some())
            .count();
        assert!((1..=4).contains(&kept), "{kept} kept");
        // A file whose kept text was dropped refers to it, so its next change
        // says the earlier text is gone instead of using the last commit.
        let dropped = first
            .iter()
            .find(|r| r.version.and_then(|v| g.version(v)).is_none())
            .unwrap();
        fs::write(d.path().join(&dropped.path), "changed").unwrap();
        let next = g.tick(d.path(), 2).unwrap();
        assert_eq!(next[0].previous, dropped.version);
        assert!(g.version(next[0].previous.unwrap()).is_none());
    }
}
