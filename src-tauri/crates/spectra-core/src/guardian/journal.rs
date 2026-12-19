//! SHA-256 linked local receipts. No prompt, file name, output or command text.
use super::digest;
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Default)]
pub struct Journal {
    path: Option<PathBuf>,
    head: String,
    length: u64,
    recent: Vec<String>,
}
impl Journal {
    pub fn recent(&self) -> &[String] {
        &self.recent
    }
    pub fn open(&mut self, dir: &Path) -> Result<(), String> {
        fs::create_dir_all(dir).map_err(|_| "Audit directory unavailable")?;
        let path = dir.join("guardian-v1.log");
        if path.is_symlink() || dir.is_symlink() {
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
        let text = fs::read_to_string(&path).map_err(|_| "Cannot verify audit log")?;
        let mut head = String::new();
        if !text.is_empty() && !text.ends_with('\n') {
            return Err("Incomplete audit log".into());
        }
        for line in text.lines() {
            let (hash, receipt) = line.split_once(' ').ok_or("Broken audit record")?;
            head = digest(format!("{head}:{receipt}"));
            if hash != head {
                return Err("Audit integrity failure".into());
            }
        }
        if self.path.is_some() && (length != self.length || self.head != head) {
            return Err("Audit log changed externally".into());
        }
        self.recent = text
            .lines()
            .rev()
            .take(24)
            .filter_map(|l| l.split_once(' ').map(|(_, s)| s.to_owned()))
            .collect();
        self.path = Some(path);
        self.head = head;
        self.length = length;
        Ok(())
    }
    pub fn append(&mut self, event: &'static str, subject: &str) -> Result<(), String> {
        let path = self.path.as_ref().ok_or("No audit log")?;
        if path.is_symlink() || self.length >= 8 * 1024 * 1024 {
            return Err("Audit log unavailable or full".into());
        }
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| "Invalid clock")?
            .as_millis();
        let receipt = format!("{now} {event} {}", &digest(subject)[..16]);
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
        self.head = head;
        self.length += line.len() as u64;
        self.recent.insert(0, receipt);
        self.recent.truncate(24);
        Ok(())
    }
}
