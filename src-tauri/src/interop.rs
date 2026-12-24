//! Only called with a root resolved by the session registry. Git uses local
//! configuration (including hooks), so require a trusted repository.
use spectra_core::timeline::{clean, Entry, Source};
use std::{
    io::Write,
    path::{Component, Path, PathBuf},
    process::{Command, Stdio},
};

/// The first option of the Git reads that run without being asked for.
const UNASKED: &str = "--no-optional-locks";

pub(crate) fn execute(root: &Path, program: &str, args: &[&str]) -> Result<String, String> {
    execute_with(root, program, args, None)
}
fn execute_with(
    root: &Path,
    program: &str,
    args: &[&str],
    input: Option<&[u8]>,
) -> Result<String, String> {
    String::from_utf8(output_of(root, program, args, input)?)
        .map_err(|_| "Non-UTF-8 output cannot be displayed safely.".into())
}
fn output_of(
    root: &Path,
    program: &str,
    args: &[&str],
    input: Option<&[u8]>,
) -> Result<Vec<u8>, String> {
    let mut cmd = Command::new(program);
    cmd.env("GIT_PAGER", "cat")
        .env("GIT_NO_REPLACE_OBJECTS", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1");
    if args.first() == Some(&UNASKED) {
        // A partial clone fetches what it lacks, through the transport the repository names.
        cmd.env("GIT_NO_LAZY_FETCH", "1");
    }
    cmd.current_dir(root)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_LITERAL_PATHSPECS", "1")
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_PAGER", "cat")
        .env("GH_HOST", "github.com")
        .env_remove("GH_REPO")
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let out = match input {
        None => cmd.output(),
        Some(bytes) => cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .and_then(|mut child| {
                // Patches are bounded by the caller; git reads all input before writing.
                child
                    .stdin
                    .take()
                    .ok_or(std::io::ErrorKind::BrokenPipe)?
                    .write_all(bytes)?;
                child.wait_with_output()
            }),
    }
    .map_err(|e| format!("{program}: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "{program} failed ({}). {}",
            out.status,
            reason(&String::from_utf8_lossy(&out.stderr))
        ));
    }
    if out.stdout.len() > 2_000_000 {
        return Err("Output too large. Narrow the selection.".into());
    }
    Ok(out.stdout)
}
/// What a failed git or gh said, for the developer: the last lines of its
/// error output, shortened. Withheld if it looks like it holds a credential.
fn reason(stderr: &str) -> String {
    const GENERIC: &str = "Check authentication, branch state, hooks and permissions.";
    let lines: Vec<&str> = stderr
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.chars().any(char::is_control))
        .collect();
    if lines.is_empty() {
        return GENERIC.into();
    }
    // Git puts "remote: " before each line a server sends; check the server's own text too.
    let server: String = lines
        .iter()
        .map(|l| l.strip_prefix("remote:").map_or(*l, str::trim))
        .collect::<Vec<_>>()
        .join("\n");
    // `sensitive` only reads the key before a line's first `=` or `:`, so
    // "error: token=…" would pass. Check the word before every separator.
    let keyed = |text: &str| {
        let text = text.to_ascii_lowercase();
        text.match_indices(['=', ':']).any(|(at, _)| {
            let key = text[..at]
                .trim_end()
                .rsplit(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '_' | '-')))
                .next()
                .unwrap_or_default();
            [
                "password",
                "passwd",
                "token",
                "secret",
                "api_key",
                "apikey",
                "api-key",
                "credential",
            ]
            .iter()
            .any(|k| key.contains(k))
        })
    };
    if spectra_core::guardian::sensitive(stderr)
        || spectra_core::guardian::sensitive(&server)
        || keyed(stderr)
    {
        return format!(
            "{GENERIC} (Its message was withheld because it may contain a credential.)"
        );
    }
    let text = lines[lines.len().saturating_sub(6)..].join(" / ");
    let short: String = text.chars().take(600).collect();
    format!(
        "It said: {short}{}",
        if short.len() < text.len() { "…" } else { "" }
    )
}

/// The commit a remote branch points at, read from the remote itself.
fn remote_head(root: &Path, destination: &str, branch: &str) -> Result<Option<String>, String> {
    let out = execute(
        root,
        "git",
        &[
            "ls-remote",
            "--heads",
            destination,
            &format!("refs/heads/{branch}"),
        ],
    )?;
    Ok(out
        .lines()
        .find(|l| l.ends_with(&format!("\trefs/heads/{branch}")))
        .and_then(|l| l.split('\t').next())
        .map(str::to_owned))
}

/// Check GitHub's answer to creating a pull request (REST `POST /pulls`).
fn created_pull(json: &str, head: &str, sha: &str, base: &str) -> Result<String, String> {
    let v: serde_json::Value =
        serde_json::from_str(json).map_err(|_| "GitHub's answer could not be read".to_string())?;
    let field = |path: &[&str]| {
        path.iter()
            .try_fold(&v, |v, k| v.get(k))
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default()
            .to_owned()
    };
    let number = v.get("number").and_then(serde_json::Value::as_u64);
    let (got_head, got_sha, got_base, url) = (
        field(&["head", "ref"]),
        field(&["head", "sha"]),
        field(&["base", "ref"]),
        field(&["html_url"]),
    );
    match number {
        Some(n) if got_head == head && got_sha == sha && got_base == base => Ok(format!(
            "Created pull request #{n}: {head} into {base} at {}. Verified with GitHub: head {got_sha}. {url}",
            &sha[..sha.len().min(12)]
        )),
        Some(n) => Err(format!(
            "GitHub created pull request #{n}, but it is {got_head} at {got_sha} into {got_base}, not what was reviewed. Inspect it on GitHub. {url}"
        )),
        None => Err("GitHub did not return a pull request".into()),
    }
}

/// The open pull request for `head` (REST `GET /pulls?head=`), as number and head commit.
fn open_pull(json: &str, head: &str) -> Result<(u64, String), String> {
    let v: serde_json::Value =
        serde_json::from_str(json).map_err(|_| "GitHub's answer could not be read".to_string())?;
    let found: Vec<_> = v
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
        .iter()
        .filter(|p| p.pointer("/head/ref").and_then(serde_json::Value::as_str) == Some(head))
        .collect();
    match found.as_slice() {
        [p] => Ok((
            p.get("number")
                .and_then(serde_json::Value::as_u64)
                .ok_or("No PR number")?,
            p.pointer("/head/sha")
                .and_then(serde_json::Value::as_str)
                .unwrap_or_default()
                .to_owned(),
        )),
        [] => Err(format!(
            "No open pull request from {head}. Create one first."
        )),
        _ => Err(format!(
            "More than one open pull request from {head}. Use GitHub."
        )),
    }
}

/// Check GitHub's answer to requesting a review (REST `POST /requested_reviewers`).
fn requested(json: &str, login: &str, number: u64) -> Result<String, String> {
    let v: serde_json::Value =
        serde_json::from_str(json).map_err(|_| "GitHub's answer could not be read".to_string())?;
    let listed = v
        .get("requested_reviewers")
        .and_then(serde_json::Value::as_array)
        .is_some_and(|r| {
            r.iter().any(|u| {
                u.get("login")
                    .and_then(serde_json::Value::as_str)
                    .is_some_and(|l| l.eq_ignore_ascii_case(login))
            })
        });
    if listed {
        Ok(format!(
            "Requested a review from {login} on pull request #{number}. Verified with GitHub: {login} is listed."
        ))
    } else {
        Err(format!(
            "GitHub answered, but {login} is not listed as a reviewer on #{number}. They may lack access to the repository."
        ))
    }
}

fn path_ok(root: &Path, path: &str) -> Result<(), String> {
    if path.is_empty() || path.contains(['\\', ':']) || path.chars().any(char::is_control) {
        return Err("Invalid file path".into());
    }
    let mut p = root.to_owned();
    for part in Path::new(path).components() {
        if !matches!(part, Component::Normal(_)) || part.as_os_str().eq_ignore_ascii_case(".git") {
            return Err("Outside worktree".into());
        }
        p.push(part);
        if let Ok(meta) = p.symlink_metadata() {
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if meta.file_attributes() & 0x400 != 0 {
                    return Err("Reparse point".into());
                }
            }
            if meta.is_symlink() {
                return Err("Link refused".into());
            }
        }
    }
    if p.is_dir() {
        return Err("Select one file".into());
    }
    Ok(())
}
fn branch(name: &str) -> Result<(), String> {
    if name.is_empty()
        || name.starts_with(['-', '/'])
        || name.contains("..")
        || !name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-/".contains(&c))
    {
        return Err("Invalid branch name".into());
    }
    Ok(())
}
/// One change block of a file's diff, as offered to the webview.
#[derive(serde::Serialize)]
struct Hunk {
    index: usize,
    hash: String,
    text: String,
}

/// Split a single-file diff into its header and change blocks. Only plain
/// text modifications qualify: new, deleted, renamed, mode-changed and binary
/// files are staged whole.
fn split_hunks(diff: &str) -> Result<(String, Vec<String>), String> {
    let mut header = String::new();
    let mut hunks: Vec<String> = Vec::new();
    for line in diff.split_inclusive('\n') {
        if line.starts_with("@@ ") {
            hunks.push(String::new());
        }
        match hunks.last_mut() {
            Some(h) => h.push_str(line),
            None => header.push_str(line),
        }
    }
    let lines: Vec<&str> = header.lines().collect();
    let plain = lines.len() == 4
        && lines[0].starts_with("diff --git a/")
        && lines[1].starts_with("index ")
        && lines[2].starts_with("--- a/")
        && lines[3].starts_with("+++ b/");
    if hunks.is_empty() {
        return Ok((header, hunks));
    }
    if lines
        .first()
        .is_some_and(|l| l.starts_with("diff --git \""))
    {
        return Err("Spectra cannot stage parts of a file whose name has quotes, backslashes or control characters. Stage the whole file.".into());
    }
    if !plain || hunks.iter().any(|h| h.contains("GIT binary patch")) {
        return Err(
            "Only text edits to tracked files can be staged in parts. Stage the whole file.".into(),
        );
    }
    Ok((header, hunks))
}

/// The files a commit would contain, read from the index.
pub fn staged_files(root: &Path) -> Result<Vec<String>, String> {
    Ok(execute(
        root,
        "git",
        &[
            "diff",
            "--cached",
            "--no-ext-diff",
            // The repository's own .gitmodules could otherwise hide a staged submodule.
            "--ignore-submodules=none",
            "--no-renames",
            "--name-only",
            "-z",
        ],
    )?
    .split('\0')
    .filter(|f| !f.is_empty())
    .map(str::to_owned)
    .collect())
}

/// Everything that is not staged yet, as "Stage all" takes it.
pub struct Stageable {
    /// What one file at a time could be staged too.
    pub files: Vec<String>,
    /// What cannot: conflicts, links, folders, protected paths and names that cannot be shown safely.
    pub left: Vec<String>,
}

/// Read from the repository itself, not from what the window listed.
pub fn stageable(root: &Path) -> Result<Stageable, String> {
    at_root(root)?;
    let mut out = Stageable {
        files: vec![],
        left: vec![],
    };
    let listed = status(
        root,
        &[
            "--porcelain=v1",
            "-z",
            "--no-renames",
            "--untracked-files=all",
        ],
    )?;
    for row in listed.split('\0') {
        let (Some(what), Some(path)) = (row.get(..2), row.get(3..)) else {
            continue;
        };
        if what.ends_with(' ') {
            continue;
        }
        let conflict = what.contains('U') || what == "AA" || what == "DD";
        if conflict || spectra_core::guardian::protected(path) || path_ok(root, path).is_err() {
            out.left.push(path.to_owned());
        } else {
            out.files.push(path.to_owned());
        }
    }
    Ok(out)
}

/// Stage exactly these files: those that were approved, whatever changed since. Gives back the new files among them
/// that are gone by now: git has nothing to stage for those, and would stop at the first one.
pub fn stage_files(root: &Path, files: &[String]) -> Result<Vec<String>, String> {
    at_root(root)?;
    for path in files {
        if spectra_core::guardian::protected(path) {
            return Err("Protected path. Use independent review outside Spectra.".into());
        }
        path_ok(root, path)?;
    }
    let missing = |f: &String| {
        root.join(f)
            .symlink_metadata()
            .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
    };
    // One that git knows is staged as deleted. Asked about these alone: the whole index can be too much to read.
    let absent: Vec<&str> = files
        .iter()
        .filter(|f| missing(f))
        .map(String::as_str)
        .collect();
    let mut known = std::collections::HashSet::new();
    let mut rest = &absent[..];
    while !rest.is_empty() {
        // As many as a Windows command line holds.
        let mut size = 0;
        let fit = rest.iter().take_while(|f| {
            size += f.len() + 3;
            size < 20_000
        });
        let (now, later) = rest.split_at(fit.count().max(1));
        let mut args = vec!["ls-files", "--cached", "-z", "--"];
        args.extend(now);
        known.extend(execute(root, "git", &args)?.split('\0').map(str::to_owned));
        rest = later;
    }
    let (gone, files): (Vec<String>, Vec<String>) = files
        .iter()
        .cloned()
        .partition(|f| missing(f) && !known.contains(f));
    if files.is_empty() {
        return Err("Nothing to stage: the files are gone.".into());
    }
    // Over standard input: hundreds of names do not fit a Windows command line.
    execute_with(
        root,
        "git",
        &["add", "--pathspec-from-file=-", "--pathspec-file-nul"],
        Some(files.join("\0").as_bytes()),
    )?;
    Ok(gone)
}

/// The text of the change a hunk write would apply, for the native
/// confirmation: computed here, not taken from the webview's preview.
pub fn hunk_preview(root: &Path, op: &str, path: &str, proof: &str) -> Result<String, String> {
    let side = if op == "hunk-unstage" {
        "staged"
    } else {
        "worktree"
    };
    let listed: Vec<serde_json::Value> =
        serde_json::from_str(&run(root, "hunks", path, side)?).map_err(|e| e.to_string())?;
    let (index, hash) = proof.split_once(':').ok_or("Choose a change first")?;
    let text = listed
        .iter()
        .find(|h| {
            h["index"].as_u64().map(|i| i.to_string()).as_deref() == Some(index)
                && h["hash"].as_str() == Some(hash)
        })
        .and_then(|h| h["text"].as_str())
        .ok_or("The change moved. Refresh the diff and choose again.")?;
    const MAX_LINES: usize = 40;
    let mut shown: Vec<&str> = text.lines().take(MAX_LINES).collect();
    let more = text.lines().count().saturating_sub(MAX_LINES);
    let tail = format!("… {more} more lines");
    if more > 0 {
        shown.push(&tail);
    }
    let mut preview = shown.join("\n");
    if preview.len() > 6000 {
        let cut = preview
            .char_indices()
            .nth(6000)
            .map_or(preview.len(), |(i, _)| i);
        preview.truncate(cut);
        preview.push('…');
    }
    Ok(preview)
}

fn hunk_hash(text: &str) -> String {
    format!(
        "{:016x}",
        spectra_core::id::mix64(spectra_core::id::fnv1a64(text.as_bytes()))
    )
}

/// The canonical directory of the Spectra sibling worktree `spectra-<value>`.
/// Refuses a symbolic link, so the directory removed is the one named.
pub fn worktree_target(root: &Path, value: &str) -> Result<PathBuf, String> {
    branch(value)?;
    if value.contains('/') {
        return Err("Use a single directory name".into());
    }
    let parent = root.parent().ok_or("No parent directory")?;
    let sibling = format!("spectra-{value}");
    let raw = parent.join(&sibling);
    match raw.symlink_metadata() {
        Ok(m) if m.file_type().is_symlink() => {
            return Err(format!(
                "{sibling} is a symbolic link, not a Spectra worktree"
            ))
        }
        Ok(_) => {}
        Err(_) => return Err("No such Spectra worktree".into()),
    }
    let dir = raw
        .canonicalize()
        .map_err(|_| "No such Spectra worktree".to_string())?;
    let expected = parent
        .canonicalize()
        .map_err(|_| "No parent directory".to_string())?
        .join(&sibling);
    if dir != expected {
        return Err(format!(
            "{sibling} is not a plain directory beside this repository"
        ));
    }
    Ok(dir)
}

/// Why `git status --porcelain --ignored` output blocks removing a worktree.
fn removal_blocker(sibling: &str, status: &str) -> Option<String> {
    let ignored: Vec<&str> = status
        .lines()
        .filter_map(|l| l.strip_prefix("!! "))
        .collect();
    if status
        .lines()
        .any(|l| !l.starts_with("!! ") && !l.is_empty())
    {
        return Some(format!(
            "{sibling} has uncommitted or untracked files. Commit or remove them first."
        ));
    }
    if !ignored.is_empty() {
        let shown: Vec<&str> = ignored.iter().take(3).copied().collect();
        let more = if ignored.len() > 3 { ", …" } else { "" };
        return Some(format!(
            "{sibling} has ignored files that removing it would delete ({}{more}). Move or delete them yourself first.",
            shown.join(", ")
        ));
    }
    None
}

/// `git status`, which only reads: it also runs unasked, whenever the review page is on screen.
/// Like the scan's own status, it starts no program the repository configures (fsmonitor) and
/// never takes the index lock, which would fail a commit an agent is making at that moment.
fn status(root: &Path, options: &[&str]) -> Result<String, String> {
    let mut args = vec![UNASKED, "-c", "core.fsmonitor=false", "status"];
    args.extend(options);
    execute(root, "git", &args)
}

/// The latest commits of the open branch as timeline entries, oldest first. Reads only, and starts
/// no program the repository configures (signature checks). None without a repository or a commit.
/// The open folder may be one inside the repository.
pub fn commits(root: &Path) -> Result<Vec<Entry>, String> {
    if !root.ancestors().any(|d| d.join(".git").exists()) {
        return Ok(vec![]);
    }
    // When it was committed, not written: that is when this branch got it.
    let args = [
        UNASKED,
        "-c",
        "log.showSignature=false",
        "log",
        "-200",
        "--no-color",
        "--encoding=UTF-8",
        "--format=%ct%x1f%h%x1f%an%x1f%s",
    ];
    let text = match output_of(root, "git", &args, None) {
        // One message in another encoding must not hide the others.
        Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
        Err(e) => {
            // A branch that has no commit yet is no failure.
            let unborn = execute(root, "git", &["symbolic-ref", "-q", "HEAD"]).is_ok()
                && execute(root, "git", &["rev-parse", "-q", "--verify", "HEAD"]).is_err();
            return if unborn { Ok(vec![]) } else { Err(e) };
        }
    };
    let mut out: Vec<Entry> = text
        .lines()
        .filter_map(|line| {
            let mut part = line.splitn(4, '\u{1f}');
            let at: u64 = part.next()?.parse().ok()?;
            let (id, who, subject) = (part.next()?, part.next()?, part.next()?);
            let mut entry = Entry::new(
                at.saturating_mul(1000),
                "Commit",
                "commit",
                "Committed",
                "informational",
                &clean(who),
                Source::Observed,
                "",
            );
            // The id stays when the message is withheld: it is how the commit is found.
            entry.summary = format!("{id} {}", clean(subject));
            Some(entry)
        })
        .collect();
    // Git gives the newest first: turned round before the stable sort, commits of one second keep their order.
    out.reverse();
    out.sort_by_key(|e| e.at_ms);
    Ok(out)
}

/// Only the top folder of a worktree is worked on.
fn at_root(root: &Path) -> Result<(), String> {
    let git = |args: &[&str]| execute(root, "git", args);
    if root.canonicalize().map_err(|e| e.to_string())? != root
        || !root.join(".git").exists()
        || git(&["rev-parse", "--is-inside-work-tree"])?.trim() != "true"
        || !git(&["rev-parse", "--show-prefix"])?.trim().is_empty()
    {
        return Err("Open the worktree root".into());
    }
    Ok(())
}

pub fn run(root: &Path, op: &str, value: &str, proof: &str) -> Result<String, String> {
    let git = |args: &[&str]| execute(root, "git", args);
    at_root(root)?;
    if value.len() > 8192 || value.contains('\0') {
        return Err("Invalid argument".into());
    }
    let clean = || {
        if status(root, &["--porcelain"])?.is_empty() {
            Ok(())
        } else {
            Err("Worktree has pending changes".to_string())
        }
    };
    let head = || git(&["rev-parse", "--verify", "HEAD"]);
    let current = || git(&["symbolic-ref", "--short", "HEAD"]);
    let staged = || {
        git(&[
            "diff",
            "--cached",
            "--no-ext-diff",
            "--no-textconv",
            "--ignore-submodules=none",
            "--binary",
        ])
    };
    match op {
        "status" => status(
            root,
            &[
                "--porcelain=v1",
                "-z",
                "--no-renames",
                "--untracked-files=all",
            ],
        ),
        "branches" => git(&["branch", "-avv", "--no-color"]),
        "trees" => git(&["worktree", "list", "--porcelain"]),
        "history" => git(&["log", "-30", "--format=%h %an %s"]),
        "summary" => status(root, &["-sb"]),
        "review" => Ok(format!(
            "{}{}{}",
            current()?,
            git(&["write-tree"])?,
            staged()?
        )),
        "hunks" | "hunk-stage" | "hunk-unstage" => {
            // value: path. "hunks" proof: "worktree" or "staged". Writes: proof "index:hash".
            path_ok(root, value)?;
            let staged_side = match op {
                "hunks" => match proof {
                    "worktree" => false,
                    "staged" => true,
                    _ => return Err("Choose working or staged changes".into()),
                },
                _ => op == "hunk-unstage",
            };
            // Names stay unquoted (non-ASCII is common); the header check
            // below still refuses names git must quote.
            let mut args = vec![
                "-c",
                "core.quotePath=false",
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                "--src-prefix=a/",
                "--dst-prefix=b/",
                "-U3",
            ];
            if staged_side {
                args.insert(3, "--cached");
            }
            args.extend(["--", value]);
            let diff = git(&args)?;
            let (header, hunks) = split_hunks(&diff)?;
            if op == "hunks" {
                let out: Vec<Hunk> = hunks
                    .into_iter()
                    .enumerate()
                    .map(|(index, text)| Hunk {
                        index,
                        hash: hunk_hash(&text),
                        text,
                    })
                    .collect();
                return serde_json::to_string(&out).map_err(|e| e.to_string());
            }
            let (index, hash) = proof.split_once(':').ok_or("Choose a change first")?;
            let hunk = index
                .parse::<usize>()
                .ok()
                .and_then(|i| hunks.get(i))
                .filter(|h| hunk_hash(h) == hash)
                .ok_or("The change moved. Refresh the diff and choose again.")?;
            let patch = format!("{header}{hunk}");
            if patch.len() > 1_000_000 {
                return Err("Change too large to stage in parts".into());
            }
            let mut apply = vec!["apply", "--cached", "--whitespace=nowarn"];
            if staged_side {
                apply.push("--reverse");
            }
            apply.push("-");
            execute_with(root, "git", &apply, Some(patch.as_bytes()))?;
            Ok(format!(
                "{} one change in {value}.",
                if staged_side { "Unstaged" } else { "Staged" }
            ))
        }
        "stage" | "unstage" | "diff" | "cached" | "code" => {
            path_ok(root, value)?;
            match op {
                "stage" => git(&["add", "--", value]),
                "unstage" if head().is_err() => git(&["rm", "--cached", "--force", "--", value]),
                "unstage" => git(&["restore", "--staged", "--", value]),
                "diff" => git(&["diff", "--no-ext-diff", "--no-textconv", "--", value]),
                "cached" => git(&[
                    "diff",
                    "--cached",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--",
                    value,
                ]),
                _ => {
                    let file = root.join(value).canonicalize().map_err(|e| e.to_string())?;
                    if !file.starts_with(root) || !file.is_file() {
                        return Err("Outside repository".into());
                    }
                    let exe = editor()?;
                    Command::new(exe)
                        .arg("--reuse-window")
                        .arg(file)
                        .spawn()
                        .map(|mut child| {
                            std::thread::spawn(move || {
                                let _ = child.wait();
                            });
                            "Launch requested. Editor activity is not tracked.".into()
                        })
                        .map_err(|e| e.to_string())
                }
            }
        }
        "commit" => {
            if value.trim().is_empty()
                || proof.is_empty()
                || proof != run(root, "review", "", "")?
                || staged()?.is_empty()
            {
                return Err("Review the current staged changes first".into());
            }
            let tree = git(&["write-tree"])?;
            git(&["commit", "-m", value])?;
            if git(&["rev-parse", "HEAD^{tree}"])? != tree {
                return Err("Commit created with a different tree. Inspect history.".into());
            }
            git(&["log", "-1", "--format=%H %an <%ae> %s"])
        }
        "create" => {
            path_ok(root, value)?;
            if value.contains('/')
                || value.trim() != value
                || value.ends_with('.')
                || value.starts_with('.')
            {
                return Err("Choose a plain root filename".into());
            }
            std::fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(root.join(value))
                .map_err(|e| e.to_string())?;
            Ok("Empty file created. Rescan to open it.".into())
        }
        "branch" => {
            branch(value)?;
            git(&["branch", value])
        }
        "switch" => {
            branch(value)?;
            clean()?;
            git(&["switch", "--no-guess", value])
        }
        "worktree" => {
            branch(value)?;
            if value.contains('/') {
                return Err("Use a single directory name".into());
            }
            // Git for Windows cannot reliably parse verbatim canonical paths.
            // The process runs in root, so pass the same checked sibling relative to it.
            let sibling = format!("spectra-{value}");
            let dir = root.parent().ok_or("No parent directory")?.join(&sibling);
            if dir.symlink_metadata().is_ok() {
                return Err("Destination exists".into());
            }
            git(&["worktree", "add", "-b", value, &format!("../{sibling}")])
        }
        "worktree-remove" => {
            // Only sibling worktrees Spectra creates (spectra-<branch>) qualify.
            // --force is never passed, and the branch is kept.
            let dir = worktree_target(root, value)?;
            if dir == root {
                return Err("Open another worktree before removing this one".into());
            }
            let sibling = format!("spectra-{value}");
            let listed = git(&["worktree", "list", "--porcelain"])?;
            let mut trees = listed
                .lines()
                .filter_map(|l| l.strip_prefix("worktree "))
                .map(|p| Path::new(p).canonicalize().ok());
            let main = trees.next().flatten();
            if main.as_deref() == Some(dir.as_path())
                || !trees.any(|t| t.as_deref() == Some(dir.as_path()))
            {
                return Err("Not a linked worktree of this repository".into());
            }
            let rel = format!("../{sibling}");
            // Ignored files (.env, local databases, build output) would be
            // deleted with the directory, so they block removal too.
            let status = git(&[
                "-C",
                &rel,
                "status",
                "--porcelain",
                "--untracked-files=all",
                "--ignored",
            ])?;
            if let Some(reason) = removal_blocker(&sibling, &status) {
                return Err(reason);
            }
            git(&["worktree", "remove", &rel])?;
            Ok(format!(
                "Removed worktree {sibling}. Branch {value} was kept."
            ))
        }
        "fetch-target" => origin(root, false),
        "fetch" => {
            if proof != origin(root, false)? {
                return Err("Fetch origin changed".into());
            }
            git(&["fetch", "--no-prune", "origin"])
        }
        "pull" | "push" => {
            let b = current()?;
            let b = b.trim();
            branch(b)?;
            let destination = origin(root, op == "push")?;
            if proof
                != run(
                    root,
                    if op == "push" {
                        "push-target"
                    } else {
                        "pull-target"
                    },
                    "",
                    "",
                )?
            {
                return Err("Destination or revision changed".into());
            }
            match op {
                "pull" => {
                    clean()?;
                    git(&["pull", "--ff-only", "--no-rebase", "origin", b])
                }
                _ => {
                    if matches!(b, "main" | "master") {
                        return Err("Review the current feature branch HEAD first".into());
                    }
                    let sha = proof.lines().last().ok_or("Missing HEAD")?.trim();
                    git(&[
                        "push",
                        "--no-follow-tags",
                        &destination,
                        &format!("{sha}:refs/heads/{b}"),
                    ])?;
                    // Read the branch back from the remote, not from the local tracking ref.
                    match remote_head(root, &destination, b)? {
                        Some(r) if r == sha => Ok(format!(
                            "Pushed {sha} to {b}. Verified with the remote: {b} is at {sha}."
                        )),
                        Some(r) => Err(format!(
                            "Git reported the push of {sha}, but the remote's {b} is at {r}. A server hook or another push may have changed it. Inspect the remote."
                        )),
                        None => Err(format!(
                            "Git reported the push, but the remote has no branch {b}. Inspect the remote."
                        )),
                    }
                }
            }
        }
        "push-target" | "pull-target" => Ok(format!(
            "{}\n{}{}",
            origin(root, op == "push-target")?,
            current()?,
            head()?
        )),
        "rules" | "comments" | "protection" | "prs" | "runs" | "pr" | "patch" | "checks"
        | "create-pr" | "reviewer" => {
            let gh = |args: &[&str]| execute(root, "gh", args);
            let url = origin(root, false)?;
            let repo = url
                .strip_prefix("https://github.com/")
                .or_else(|| url.strip_prefix("git@github.com:"))
                .ok_or("Unknown GitHub host")?
                .trim_end_matches(".git");
            let base = || {
                gh(&["api", &format!("repos/{repo}"), "--jq", ".default_branch"])
                    .map(|b| b.trim().to_owned())
            };
            // HEAD as part of the association, so a confirmed pull request is
            // for the commit that was listed, not one committed since.
            let at = head().map(|h| h.trim().to_owned()).ok();
            let association = if matches!(op, "prs" | "create-pr" | "reviewer") {
                format!(
                    "{repo} · {} @ {} → {}",
                    current().as_deref().unwrap_or("(detached)").trim(),
                    at.as_deref()
                        .map_or("(no commits)", |s| &s[..s.len().min(12)]),
                    base()?
                )
            } else {
                String::new()
            };
            if association != proof && matches!(op, "reviewer" | "create-pr") {
                return Err("Refresh GitHub association first".into());
            }
            match op {
                "prs" => Ok(format!(
                    "{association}\n{}",
                    gh(&[
                        "api",
                        &format!("repos/{repo}/pulls?state=open&per_page=50"),
                        "--jq",
                        r##".[] | "#\(.number)\t\(.head.ref) → \(.base.ref)\t\(.title)""##,
                    ])?
                )),
                "rules" => gh(&["api", &format!("repos/{repo}/rules/branches/main")]),
                "protection" => gh(&["api", &format!("repos/{repo}/branches/main/protection")]),
                "runs" => gh(&["run", "list", "-R", repo, "--limit", "20"]),
                "create-pr" => {
                    let b = current()?;
                    let b = b.trim();
                    branch(b)?;
                    let base = base()?;
                    branch(&base)?;
                    if b == base || matches!(b, "main" | "master") || value.trim().is_empty() {
                        return Err("Use a feature branch and title".into());
                    }
                    // The pull request is for what is on the remote, so that must be the
                    // HEAD the confirmed association named (read with it above).
                    let sha = at.clone().ok_or("Missing HEAD")?;
                    // The PR opens in the fetch repository with a same-repo head, so a
                    // separate push URL (a fork) would leave the checked branch elsewhere.
                    let pushed = origin(root, true)?;
                    let same = |u: &str| {
                        u.strip_prefix("https://github.com/")
                            .or_else(|| u.strip_prefix("git@github.com:"))
                            .map(|n| n.trim_end_matches(".git").to_ascii_lowercase())
                    };
                    if same(&pushed) != same(&url) {
                        return Err("Origin pushes to a different repository than it fetches from. Open this pull request on GitHub.".into());
                    }
                    if remote_head(root, &url, b)?.as_deref() != Some(sha.as_str()) {
                        return Err(format!(
                            "The remote's {b} is not at this HEAD ({}). Push first.",
                            &sha[..sha.len().min(12)]
                        ));
                    }
                    let answer = gh(&[
                        "api",
                        "-X",
                        "POST",
                        &format!("repos/{repo}/pulls"),
                        "-f",
                        &format!("title={value}"),
                        "-f",
                        &format!("head={b}"),
                        "-f",
                        &format!("base={base}"),
                        "-f",
                        "body=",
                    ])?;
                    created_pull(&answer, b, &sha, &base)
                }
                "reviewer" => {
                    branch(value)?;
                    if value.contains('/') {
                        return Err("Enter one GitHub account".into());
                    }
                    let b = current()?;
                    let b = b.trim();
                    branch(b)?;
                    let owner = repo.split('/').next().ok_or("Unknown owner")?;
                    let (number, _) = open_pull(
                        &gh(&[
                            "api",
                            &format!("repos/{repo}/pulls?state=open&head={owner}:{b}&per_page=5"),
                        ])?,
                        b,
                    )?;
                    let answer = gh(&[
                        "api",
                        "-X",
                        "POST",
                        &format!("repos/{repo}/pulls/{number}/requested_reviewers"),
                        "-f",
                        &format!("reviewers[]={value}"),
                    ])?;
                    requested(&answer, value, number)
                }
                _ => {
                    if value.is_empty() || !value.bytes().all(|b| b.is_ascii_digit()) {
                        return Err("Enter a PR number".into());
                    }
                    match op {
                        "comments" => gh(&[
                            "api",
                            "--paginate",
                            &format!("repos/{repo}/pulls/{value}/comments?per_page=100"),
                        ]),
                        "patch" => gh(&["pr", "diff", value, "-R", repo]),
                        "checks" => gh(&[
                            "pr",
                            "view",
                            value,
                            "-R",
                            repo,
                            "--json",
                            "statusCheckRollup,mergeable,reviewDecision,headRefOid,url",
                        ]),
                        _ => gh(&[
                            "pr",
                            "view",
                            value,
                            "-R",
                            repo,
                            "--json",
                            "title,state,author,body,reviews,comments,headRefName,baseRefName",
                        ]),
                    }
                }
            }
        }
        _ => Err("Unsupported operation".into()),
    }
}
fn editor() -> Result<std::path::PathBuf, String> {
    #[cfg(windows)]
    {
        let (folder, exe) = ("Microsoft VS Code", "Code.exe");
        for base in [
            std::env::var_os("LOCALAPPDATA").map(|p| Path::new(&p).join("Programs")),
            std::env::var_os("ProgramFiles").map(Into::into),
        ]
        .into_iter()
        .flatten()
        {
            let path = base.join(folder).join(exe);
            if path.is_file() {
                return Ok(path);
            }
        }
    }
    #[cfg(not(windows))]
    for dir in ["/usr/bin", "/usr/local/bin", "/snap/bin"] {
        let path = Path::new(dir).join("code");
        if path.is_file() {
            return Ok(path);
        }
    }
    Err("Editor executable unavailable in supported locations".into())
}

pub(crate) fn origin(root: &Path, push: bool) -> Result<String, String> {
    let args = if push {
        vec!["remote", "get-url", "--push", "--all", "origin"]
    } else {
        vec!["remote", "get-url", "--all", "origin"]
    };
    let url = execute(root, "git", &args)?;
    let url = url.trim();
    let name = url
        .strip_prefix("https://github.com/")
        .or_else(|| url.strip_prefix("git@github.com:"))
        .ok_or("Require a plain GitHub origin")?;
    branch(name)?;
    if name.split('/').count() != 2
        || name
            .split('/')
            .any(|part| part.is_empty() || part.starts_with('.'))
    {
        return Err("Unexpected origin".into());
    }
    Ok(url.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn failure_reasons_are_shown_unless_they_hold_a_credential() {
        assert!(reason("").starts_with("Check authentication"));
        let r = reason("remote: error\nremote: GH006: Protected branch update failed\n");
        assert_eq!(
            r,
            "It said: remote: error / remote: GH006: Protected branch update failed"
        );
        let r = reason("remote: token=hunter2\nerror: failed to push\n");
        assert!(r.contains("withheld") && !r.contains("hunter2"));
        let r = reason("remote: error: token=hunter2\nerror: failed to push\n");
        assert!(r.contains("withheld") && !r.contains("hunter2"));
        let r = reason("fatal: rejected: password: hunter2\n");
        assert!(r.contains("withheld") && !r.contains("hunter2"));
        let r = reason("fatal: could not read from https://user:hunter2@github.com/x/y\n");
        assert!(r.contains("withheld") && !r.contains("hunter2"));
        assert!(reason(&"x".repeat(2000)).ends_with('…'));
    }

    #[test]
    fn commits_are_read_in_order_and_run_no_configured_program() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        assert!(commits(&root).unwrap().is_empty());
        let git = |args: &[&str]| execute(&root, "git", args).unwrap();
        git(&["init", "-q"]);
        assert!(commits(&root).unwrap().is_empty());
        git(&["config", "log.showSignature", "true"]);
        git(&["config", "gpg.program", "./ran.sh"]);
        for (at, text) in [("1700000000", "first"), ("1700000100", "token=hunter2")] {
            execute(
                &root,
                "git",
                &[
                    "-c",
                    "user.name=Ada",
                    "-c",
                    "user.email=ada@example.com",
                    "-c",
                    "commit.gpgsign=false",
                    "commit",
                    "-q",
                    "--allow-empty",
                    "--date",
                    at,
                    "-m",
                    text,
                ],
            )
            .unwrap();
        }
        let got = commits(&root).unwrap();
        assert_eq!(got.len(), 2);
        // In one second too, as these usually are.
        assert!(got[0].at_ms <= got[1].at_ms);
        let first = &got[0];
        assert!(first.summary.ends_with(" first"));
        assert_eq!(
            (first.actor.as_str(), first.category.as_str()),
            ("Ada", "Commit")
        );
        // A message that looks like a credential is withheld, as everywhere in the timeline.
        assert!(got.iter().all(|e| !e.summary.contains("hunter2")));
        // Its id is not.
        let id = git(&["log", "-1", "--format=%h"]);
        assert!(got[1].summary.starts_with(&format!("{} [", id.trim())));
        // A folder in the repository has the same commits.
        let sub = root.join("sub");
        std::fs::create_dir(&sub).unwrap();
        assert_eq!(commits(&sub).unwrap().len(), 2);

        // Bytes that are no UTF-8, under no other name, hide nothing else.
        std::fs::write(root.join("m"), b"caf\xe9").unwrap();
        #[rustfmt::skip]
        git(&["-c", "user.name=Ada", "-c", "user.email=ada@example.com", "-c", "commit.gpgsign=false",
            "commit", "-q", "--allow-empty", "-F", "m"]);
        let got = commits(&root).unwrap();
        assert_eq!(got.len(), 3);
        assert!(got.iter().any(|e| e.summary.contains(" caf")));

        // A failed read is said, not shown as no commits.
        let tip = root
            .join(".git")
            .join(git(&["symbolic-ref", "HEAD"]).trim());
        std::fs::write(tip, "1".repeat(40)).unwrap();
        assert!(commits(&root).is_err());
        // In a partial clone it is not fetched either: that starts the program the repository names.
        #[cfg(unix)]
        {
            let ran = root.join("ran");
            let script = root.join("ssh.sh");
            std::fs::write(&script, format!("#!/bin/sh\ntouch '{}'\n", ran.display())).unwrap();
            for (key, value) in [
                ("core.repositoryformatversion", "1"),
                ("extensions.partialClone", "origin"),
                ("remote.origin.promisor", "true"),
                ("remote.origin.url", "ssh://example.invalid/x"),
                (
                    "core.sshCommand",
                    &format!("/bin/sh '{}'", script.display()),
                ),
            ] {
                git(&["config", key, value]);
            }
            assert!(commits(&root).is_err());
            assert!(!ran.exists());
        }
    }

    #[test]
    fn a_status_runs_no_configured_program_and_leaves_the_index_alone() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let git = |args: &[&str]| execute(&root, "git", args).unwrap();
        git(&["init", "-q"]);
        fs::write(root.join("a.txt"), "a\n").unwrap();
        git(&["add", "a.txt"]);
        // The same text written again, at another time: a status that may lock would refresh the index.
        fs::write(root.join("a.txt"), "a\n").unwrap();
        fs::File::options()
            .write(true)
            .open(root.join("a.txt"))
            .unwrap()
            .set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000_000))
            .unwrap();
        // Git runs this through a shell, on Windows too.
        git(&["config", "core.fsmonitor", "echo ran > ran.txt; false"]);
        let index = fs::read(root.join(".git/index")).unwrap();
        for op in ["status", "summary"] {
            assert!(run(&root, op, "", "").unwrap().contains("A  a.txt"));
        }
        assert!(!root.join("ran.txt").exists());
        assert_eq!(fs::read(root.join(".git/index")).unwrap(), index);
        // The setting does run it, and a plain status does write the index: the test proves something.
        git(&["status", "--porcelain"]);
        assert!(root.join("ran.txt").exists());
        assert_ne!(fs::read(root.join(".git/index")).unwrap(), index);
    }

    #[test]
    fn a_staged_submodule_is_named_even_if_the_repository_ignores_it() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let git = |args: &[&str]| execute(&root, "git", args).unwrap();
        git(&["init", "-q"]);
        fs::write(
            root.join(".gitmodules"),
            "[submodule \"sub\"]\n\tpath = sub\n\turl = ./sub\n\tignore = all\n",
        )
        .unwrap();
        git(&["add", ".gitmodules"]);
        let link = |c: char| format!("160000,{},sub", c.to_string().repeat(40));
        git(&["update-index", "--add", "--cacheinfo", &link('1')]);
        git(&[
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@example.invalid",
            "commit",
            "-qm",
            "a",
        ]);
        assert!(staged_files(&root).unwrap().is_empty());
        let before = run(&root, "review", "", "").unwrap();
        git(&["update-index", "--cacheinfo", &link('2')]);
        assert_eq!(staged_files(&root).unwrap(), ["sub"]);
        let after = run(&root, "review", "", "").unwrap();
        assert!(after != before && after.contains("Subproject commit 2222"));
    }

    #[test]
    fn github_answers_are_checked_against_what_was_reviewed() {
        let pr = r#"{"number":7,"html_url":"https://github.com/o/r/pull/7","head":{"ref":"feature","sha":"abc123"},"base":{"ref":"main"}}"#;
        assert!(created_pull(pr, "feature", "abc123", "main")
            .unwrap()
            .contains("#7"));
        assert!(created_pull(pr, "feature", "fff", "main").is_err());
        assert!(created_pull(pr, "feature", "abc123", "develop").is_err());
        assert!(created_pull(
            r#"{"message":"Validation Failed"}"#,
            "feature",
            "abc123",
            "main"
        )
        .is_err());
        let list = r#"[{"number":7,"head":{"ref":"feature","sha":"abc"}},{"number":8,"head":{"ref":"other","sha":"d"}}]"#;
        assert_eq!(open_pull(list, "feature").unwrap(), (7, "abc".to_owned()));
        assert!(open_pull(list, "missing").is_err());
        assert!(open_pull(
            r#"[{"number":1,"head":{"ref":"f"}},{"number":2,"head":{"ref":"f"}}]"#,
            "f"
        )
        .is_err());
        let asked = r#"{"requested_reviewers":[{"login":"Reviewer-A"}]}"#;
        assert!(requested(asked, "reviewer-a", 7).is_ok());
        assert!(requested(asked, "someone", 7).is_err());
        assert!(requested(r#"{"requested_reviewers":[]}"#, "reviewer-a", 7).is_err());
    }

    /// Remote writes against a controlled remote: a bare repository on disk,
    /// reached through a repository-local SSH command, so the origin keeps its
    /// GitHub form and git uses its real transport.
    ///
    /// It runs in a child test process with global, system and
    /// environment-injected git configuration removed, so a machine's own
    /// URL rewrites cannot send it anywhere else.
    #[cfg(unix)]
    #[test]
    fn controlled_remote_writes() {
        let mut child = Command::new(std::env::current_exe().unwrap());
        child
            .args([
                "--exact",
                "interop::tests::controlled_remote_writes_hermetic",
                "--ignored",
                "--test-threads=1",
            ])
            .env("SPECTRA_HERMETIC_GIT", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            // These override core.sshCommand and would reach the real github.com.
            .env_remove("GIT_SSH_COMMAND")
            .env_remove("GIT_SSH")
            .env_remove("GIT_SSH_VARIANT");
        for (key, _) in std::env::vars_os() {
            if key.to_string_lossy().starts_with("GIT_CONFIG_")
                && key != "GIT_CONFIG_GLOBAL"
                && key != "GIT_CONFIG_NOSYSTEM"
            {
                child.env_remove(key);
            }
        }
        let out = child.output().unwrap();
        let text = String::from_utf8_lossy(&out.stdout);
        assert!(
            out.status.success() && text.contains("1 passed"),
            "{text}{}",
            String::from_utf8_lossy(&out.stderr)
        );
    }

    #[cfg(unix)]
    #[test]
    #[ignore = "run by controlled_remote_writes in a clean git environment"]
    fn controlled_remote_writes_hermetic() {
        use std::os::unix::fs::PermissionsExt;
        assert!(
            std::env::var_os("SPECTRA_HERMETIC_GIT").is_some(),
            "run through controlled_remote_writes"
        );
        let dir = std::env::temp_dir().join(format!(
            "spectra-remote-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&dir).unwrap();
        let dir = dir.canonicalize().unwrap();
        let remotes = dir.join("remotes");
        let bare = remotes.join("example/fixture.git");
        fs::create_dir_all(&bare).unwrap();
        let sh = |cwd: &Path, args: &[&str]| execute(cwd, "git", args).unwrap();
        sh(&bare, &["init", "--bare", "-q", "-b", "main"]);
        let ssh = dir.join("ssh");
        fs::write(
            &ssh,
            format!(
                "#!/bin/sh\ncd '{}' && exec sh -c \"PATH=\\\"$(git --exec-path):\\$PATH\\\"; $2\"\n",
                remotes.display()
            ),
        )
        .unwrap();
        let exec = fs::Permissions::from_mode(0o755);
        fs::set_permissions(&ssh, exec.clone()).unwrap();
        let hook = |name: &str, body: Option<&str>| {
            let path = bare.join("hooks").join(name);
            match body {
                Some(b) => {
                    fs::write(&path, format!("#!/bin/sh\n{b}\n")).unwrap();
                    fs::set_permissions(&path, exec.clone()).unwrap();
                }
                None => fs::remove_file(&path).unwrap(),
            }
        };
        let setup = |repo: &Path| {
            for (k, v) in [
                ("user.name", "Fixture"),
                ("user.email", "fixture@example.invalid"),
                ("commit.gpgsign", "false"),
                ("core.sshCommand", ssh.to_str().unwrap()),
                ("ssh.variant", "simple"),
            ] {
                sh(repo, &["config", k, v]);
            }
        };
        let root = dir.join("repo");
        fs::create_dir(&root).unwrap();
        sh(&root, &["init", "-q", "-b", "main"]);
        setup(&root);
        sh(
            &root,
            &[
                "remote",
                "add",
                "origin",
                "git@github.com:example/fixture.git",
            ],
        );
        let commit = |repo: &Path, text: &str| {
            fs::write(repo.join("file.txt"), text).unwrap();
            sh(repo, &["add", "file.txt"]);
            sh(repo, &["commit", "-q", "-m", text]);
            sh(repo, &["rev-parse", "HEAD"]).trim().to_owned()
        };
        commit(&root, "one");
        sh(&root, &["push", "-q", "origin", "main"]);
        let at = |b: &str| sh(&bare, &["rev-parse", b]).trim().to_owned();

        // Push is refused from main, and checked against the remote afterwards.
        assert!(run(
            &root,
            "push",
            "",
            &run(&root, "push-target", "", "").unwrap()
        )
        .is_err());
        sh(&root, &["switch", "-q", "-c", "feature"]);
        let first = commit(&root, "two");
        let target = run(&root, "push-target", "", "").unwrap();
        let out = run(&root, "push", "", &target).unwrap();
        assert!(out.contains("Verified with the remote"), "{out}");
        assert_eq!(at("feature"), first);

        // A confirmation for an older HEAD does not push the new one.
        commit(&root, "three");
        assert!(run(&root, "push", "", &target).is_err());
        assert_eq!(at("feature"), first);

        // The server's refusal reaches the developer.
        hook(
            "pre-receive",
            Some("echo 'feature branches are frozen by the fixture' >&2; exit 1"),
        );
        let refused = run(
            &root,
            "push",
            "",
            &run(&root, "push-target", "", "").unwrap(),
        )
        .unwrap_err();
        assert!(refused.contains("frozen by the fixture"), "{refused}");
        hook(
            "pre-receive",
            Some("echo 'token=fixture-secret-value' >&2; exit 1"),
        );
        let withheld = run(
            &root,
            "push",
            "",
            &run(&root, "push-target", "", "").unwrap(),
        )
        .unwrap_err();
        assert!(
            withheld.contains("withheld") && !withheld.contains("fixture-secret"),
            "{withheld}"
        );
        hook("pre-receive", None);

        // A push git reports as done but the remote does not show is not reported as done.
        hook(
            "post-receive",
            Some("read old new ref; git update-ref \"$ref\" \"$old\""),
        );
        let moved = run(
            &root,
            "push",
            "",
            &run(&root, "push-target", "", "").unwrap(),
        )
        .unwrap_err();
        assert!(moved.contains(&format!("is at {first}")), "{moved}");
        hook("post-receive", None);
        let out = run(
            &root,
            "push",
            "",
            &run(&root, "push-target", "", "").unwrap(),
        )
        .unwrap();
        assert!(out.contains("Verified"), "{out}");

        // Fetch and fast-forward pull bring in another developer's push to main.
        let other = dir.join("other");
        execute(
            &dir,
            "git",
            &[
                "-c",
                &format!("core.sshCommand={}", ssh.display()),
                "-c",
                "ssh.variant=simple",
                "clone",
                "-q",
                "git@github.com:example/fixture.git",
                "other",
            ],
        )
        .unwrap();
        setup(&other);
        let theirs = commit(&other, "from elsewhere");
        sh(&other, &["push", "-q", "origin", "main"]);
        run(
            &root,
            "fetch",
            "",
            &run(&root, "fetch-target", "", "").unwrap(),
        )
        .unwrap();
        sh(&root, &["switch", "-q", "main"]);
        run(
            &root,
            "pull",
            "",
            &run(&root, "pull-target", "", "").unwrap(),
        )
        .unwrap();
        assert_eq!(sh(&root, &["rev-parse", "HEAD"]).trim(), theirs);
        // Pull is fast-forward only: diverged history is refused, not merged.
        commit(&root, "local");
        commit(&other, "remote again");
        sh(&other, &["push", "-q", "origin", "main"]);
        let diverged = run(
            &root,
            "pull",
            "",
            &run(&root, "pull-target", "", "").unwrap(),
        )
        .unwrap_err();
        assert!(diverged.contains("It said"), "{diverged}");
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn isolated_workflow() {
        let dir = std::env::temp_dir().join(format!(
            "spectra-interop-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&dir).unwrap();
        let dir = dir.canonicalize().unwrap();
        let root = dir.join("repo");
        fs::create_dir(&root).unwrap();
        let git = |args: &[&str]| execute(&root, "git", args).unwrap();
        git(&["init", "-b", "main"]);
        git(&["config", "user.name", "Fixture"]);
        git(&["config", "user.email", "fixture@example.invalid"]);
        git(&["config", "commit.gpgsign", "false"]);
        let call = |op: &str, arg: &str| run(&root, op, arg, "");
        fs::create_dir(root.join(".github")).unwrap();
        for f in ["one.txt", "two [x].txt", ".github/x.yml"] {
            fs::write(root.join(f), f).unwrap();
        }
        let all = stageable(&root).unwrap();
        assert_eq!(all.files, ["one.txt", "two [x].txt"]);
        assert_eq!(all.left, [".github/x.yml"]);
        fs::write(root.join("later.txt"), "not approved").unwrap();
        stage_files(&root, &all.files).unwrap();
        assert_eq!(staged_files(&root).unwrap(), all.files);
        for bad in [".github/x.yml", "../out", ".git/config"] {
            assert!(stage_files(&root, &[bad.into()]).is_err());
        }
        assert!(stage_files(&root, &[]).is_err());
        // One that is gone is staged as gone; what is staged already is not listed again.
        git(&["commit", "-m", "first"]);
        fs::remove_file(root.join("one.txt")).unwrap();
        fs::remove_file(root.join("later.txt")).unwrap();
        let gone = stageable(&root).unwrap().files;
        assert_eq!(gone, ["one.txt"]);
        // New files that are gone since do not keep the others from being staged. More of them than one command
        // line holds: each is still told apart from one that git knows.
        let never: Vec<String> = (0..300)
            .map(|i| format!("{}{i}", "n".repeat(100)))
            .collect();
        let approved = [never.clone(), gone.clone()].concat();
        assert_eq!(stage_files(&root, &approved).unwrap(), never);
        assert_eq!(staged_files(&root).unwrap(), gone);
        assert!(stage_files(&root, &never).is_err());
        assert!(stageable(&root).unwrap().files.is_empty());
        git(&["reset", "--hard"]);
        git(&["update-ref", "-d", "HEAD"]);
        git(&["rm", "-r", "--cached", "."]);
        fs::remove_dir_all(root.join(".github")).unwrap();
        for f in ["one.txt", "two [x].txt"] {
            fs::remove_file(root.join(f)).unwrap();
        }
        for invalid in ["../out", ".git/config", "/etc/passwd", ".", "*"] {
            assert!(call("stage", invalid).is_err())
        }
        assert!(call("branch", "-D").is_err());
        assert!(call("force", "main").is_err());
        assert!(call("push-target", "").is_err());
        let remote = "https://github.com/example/fixture.git";
        git(&["remote", "add", "origin", remote]);
        assert_eq!(call("fetch-target", "").unwrap(), remote);
        assert!(call("pull-target", "").is_err());
        assert!(run(&root, "fetch", "", "wrong").is_err());
        call("create", "-literal").unwrap();
        assert!(call("create", "-literal").is_err());
        assert!(call("create", "../outside").is_err());
        fs::write(root.join("-literal"), "first").unwrap();
        call("stage", "-literal").unwrap();
        let old = call("review", "").unwrap();
        fs::write(root.join("-literal"), "second").unwrap();
        call("unstage", "-literal").unwrap();
        assert!(git(&["ls-files", "--stage"]).is_empty());
        assert_eq!(fs::read_to_string(root.join("-literal")).unwrap(), "second");
        call("stage", "-literal").unwrap();
        assert!(run(&root, "commit", "stale", &old).is_err());
        let token = call("review", "").unwrap();
        let result = run(&root, "commit", "literal $(not-a-command)", &token).unwrap();
        assert!(result.contains("Fixture <fixture@example.invalid> literal $(not-a-command)"));
        git(&["switch", "--detach"]);
        assert_eq!(call("fetch-target", "").unwrap(), remote);
        assert!(call("push-target", "").is_err());
        call("branch", "feature").unwrap();
        call("switch", "feature").unwrap();
        fs::write(root.join("-literal"), "dirty").unwrap();
        assert!(call("switch", "main").is_err());
        assert!(call("diff", "-literal").unwrap().contains("+dirty"));
        call("worktree", "isolated").unwrap();
        assert_eq!(
            fs::read_to_string(dir.join("spectra-isolated/-literal")).unwrap(),
            "second"
        );
        assert_eq!(fs::read_to_string(root.join("-literal")).unwrap(), "dirty");
        // The same relative file can have different working and staged contents
        // in each worktree. Stage through the normal command in the sibling.
        let sibling = dir.join("spectra-isolated");
        fs::write(sibling.join("-literal"), "sibling edit\n").unwrap();
        run(&sibling, "stage", "-literal", "").unwrap();
        assert!(run(&sibling, "cached", "-literal", "")
            .unwrap()
            .contains("+sibling edit"));
        assert!(call("cached", "-literal").unwrap().is_empty());
        assert!(call("diff", "-literal").unwrap().contains("+dirty"));
        assert!(run(&sibling, "diff", "-literal", "").unwrap().is_empty());
        // Removal: never the open or main worktree, never a dirty one, never --force.
        assert!(call("worktree-remove", "missing").is_err());
        assert!(run(&sibling, "worktree-remove", "isolated", "").is_err());
        call("worktree", "scratch").unwrap();
        let scratch = dir.join("spectra-scratch");
        fs::write(scratch.join("-literal"), "uncommitted").unwrap();
        assert!(call("worktree-remove", "scratch").is_err());
        assert!(scratch.join("-literal").exists());
        git(&["-C", "../spectra-scratch", "checkout", "--", "-literal"]);
        // Ignored files would be deleted with the directory: they block removal.
        fs::write(scratch.join(".env"), "SECRET=1").unwrap();
        let common = git(&["rev-parse", "--git-common-dir"]);
        fs::write(root.join(common.trim()).join("info/exclude"), ".env\n").unwrap();
        let refused = call("worktree-remove", "scratch").unwrap_err();
        assert!(refused.contains("ignored files"), "{refused}");
        assert!(scratch.join(".env").exists());
        fs::remove_file(scratch.join(".env")).unwrap();
        // A symbolic link named like a Spectra worktree is never followed.
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&scratch, dir.join("spectra-alias")).unwrap();
            let refused = call("worktree-remove", "alias").unwrap_err();
            assert!(refused.contains("symbolic link"), "{refused}");
            assert!(scratch.exists());
            fs::remove_file(dir.join("spectra-alias")).unwrap();
        }
        call("worktree-remove", "scratch").unwrap();
        assert!(!scratch.exists());
        assert!(git(&["branch", "--list", "scratch"]).contains("scratch"));
        let target = call("push-target", "").unwrap();
        assert!(target.contains("feature"));
        git(&[
            "remote",
            "set-url",
            "origin",
            "https://github.com/example/changed.git",
        ]);
        assert!(run(&root, "push", "", &target).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&dir, root.join("escape")).unwrap();
            assert!(call("stage", "escape/x").is_err());
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn hunk_staging() {
        let dir = std::env::temp_dir().join(format!(
            "spectra-hunks-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&dir).unwrap();
        let root = dir.canonicalize().unwrap();
        let git = |args: &[&str]| execute(&root, "git", args).unwrap();
        git(&["init", "-b", "main"]);
        git(&["config", "user.name", "Fixture"]);
        git(&["config", "user.email", "fixture@example.invalid"]);
        git(&["config", "commit.gpgsign", "false"]);
        // Settings that would change the diff's shape must not break parsing.
        git(&["config", "diff.noprefix", "true"]);
        git(&["config", "color.ui", "always"]);
        let lines: Vec<String> = (1..=30).map(|i| format!("line {i}")).collect();
        fs::write(root.join("a.txt"), lines.join("\n") + "\n").unwrap();
        git(&["add", "a.txt"]);
        git(&["commit", "-m", "base"]);
        let mut edited = lines.clone();
        edited[1] = "line 2 changed".into();
        edited[27] = "line 28 changed".into();
        fs::write(root.join("a.txt"), edited.join("\n") + "\n").unwrap();
        let call = |op: &str, proof: &str| run(&root, op, "a.txt", proof);
        let list = |side: &str| -> Vec<serde_json::Value> {
            serde_json::from_str(&call("hunks", side).unwrap()).unwrap()
        };
        let work = list("worktree");
        assert_eq!(work.len(), 2);
        assert!(list("staged").is_empty());
        assert!(call("hunks", "other").is_err());
        let proof =
            |h: &serde_json::Value| format!("{}:{}", h["index"], h["hash"].as_str().unwrap());
        // A stale or forged fingerprint is refused and nothing is staged.
        assert!(call("hunk-stage", "1:0000000000000000").is_err());
        assert!(call("hunk-stage", "9:abc").is_err());
        assert!(call("hunk-stage", "").is_err());
        assert!(git(&["diff", "--cached"]).is_empty());
        // The native confirmation shows the change itself, computed natively.
        let preview = hunk_preview(&root, "hunk-stage", "a.txt", &proof(&work[1])).unwrap();
        assert!(preview.contains("+line 28 changed") && !preview.contains("line 2 changed"));
        assert!(hunk_preview(&root, "hunk-stage", "a.txt", "1:0000000000000000").is_err());
        // Stage only the second change.
        call("hunk-stage", &proof(&work[1])).unwrap();
        let cached = git(&["diff", "--cached", "--no-color"]);
        assert!(cached.contains("+line 28 changed") && !cached.contains("+line 2 changed"));
        let rest = git(&["diff", "--no-color"]);
        assert!(rest.contains("+line 2 changed") && !rest.contains("+line 28 changed"));
        // The working file is never touched.
        assert_eq!(
            fs::read_to_string(root.join("a.txt")).unwrap(),
            edited.join("\n") + "\n"
        );
        // The previous fingerprint no longer matches the working diff.
        assert!(call("hunk-stage", &proof(&work[1])).is_err());
        // Unstage it again from the staged side.
        let staged = list("staged");
        assert_eq!(staged.len(), 1);
        call("hunk-unstage", &proof(&staged[0])).unwrap();
        assert!(git(&["diff", "--cached"]).is_empty());
        assert_eq!(list("worktree").len(), 2);
        // Non-ASCII names are split like any other file.
        fs::write(root.join("café.txt"), lines.join("\n") + "\n").unwrap();
        git(&["add", "café.txt"]);
        git(&["commit", "-m", "accent"]);
        fs::write(root.join("café.txt"), edited.join("\n") + "\n").unwrap();
        let accent: Vec<serde_json::Value> =
            serde_json::from_str(&run(&root, "hunks", "café.txt", "worktree").unwrap()).unwrap();
        assert_eq!(accent.len(), 2);
        // New and mode-changed files are not split.
        fs::write(root.join("b.txt"), "new\n").unwrap();
        git(&["add", "-N", "b.txt"]);
        assert!(run(&root, "hunks", "b.txt", "worktree").is_err());
        assert!(run(&root, "hunks", "../x", "worktree").is_err());
        fs::remove_dir_all(dir).unwrap();
    }
}
