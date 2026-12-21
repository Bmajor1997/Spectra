//! Only called with a root resolved by the session registry. Git uses local
//! configuration (including hooks), so require a trusted repository.
use std::{
    io::Write,
    path::{Component, Path},
    process::{Command, Stdio},
};

fn execute(root: &Path, program: &str, args: &[&str]) -> Result<String, String> {
    execute_with(root, program, args, None)
}
fn execute_with(
    root: &Path,
    program: &str,
    args: &[&str],
    input: Option<&[u8]>,
) -> Result<String, String> {
    let mut cmd = Command::new(program);
    cmd.env("GIT_PAGER", "cat")
        .env("GIT_NO_REPLACE_OBJECTS", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1");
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
            "{program} failed ({}). Check authentication, branch state, hooks and permissions.",
            out.status
        ));
    }
    if out.stdout.len() > 2_000_000 {
        return Err("Output too large. Narrow the selection.".into());
    }
    String::from_utf8(out.stdout).map_err(|_| "Non-UTF-8 output cannot be displayed safely.".into())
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

pub fn run(root: &Path, op: &str, value: &str, proof: &str) -> Result<String, String> {
    let git = |args: &[&str]| execute(root, "git", args);
    if root.canonicalize().map_err(|e| e.to_string())? != root
        || !root.join(".git").exists()
        || git(&["rev-parse", "--is-inside-work-tree"])?.trim() != "true"
        || !git(&["rev-parse", "--show-prefix"])?.trim().is_empty()
    {
        return Err("Open the worktree root".into());
    }
    if value.len() > 8192 || value.contains('\0') {
        return Err("Invalid argument".into());
    }
    let clean = || {
        if git(&["status", "--porcelain"])?.is_empty() {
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
            "--binary",
        ])
    };
    match op {
        "status" => git(&[
            "status",
            "--porcelain=v1",
            "-z",
            "--no-renames",
            "--untracked-files=all",
        ]),
        "branches" => git(&["branch", "-avv", "--no-color"]),
        "trees" => git(&["worktree", "list", "--porcelain"]),
        "history" => git(&["log", "-30", "--format=%h %an %s"]),
        "summary" => git(&["status", "-sb"]),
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
                    git(&[
                        "push",
                        "--no-follow-tags",
                        &destination,
                        &format!(
                            "{}:refs/heads/{b}",
                            proof.lines().last().ok_or("Missing HEAD")?
                        ),
                    ])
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
            let association = format!(
                "{repo} · {}",
                current().as_deref().unwrap_or("(detached)").trim()
            );
            if association != proof && matches!(op, "reviewer" | "create-pr") {
                return Err("Refresh GitHub association first".into());
            }
            match op {
                "prs" => Ok(format!(
                    "{association}\n{}",
                    gh(&["pr", "list", "-R", repo])?
                )),
                "rules" => gh(&["api", &format!("repos/{repo}/rules/branches/main")]),
                "protection" => gh(&["api", &format!("repos/{repo}/branches/main/protection")]),
                "runs" => gh(&["run", "list", "-R", repo, "--limit", "20"]),
                "create-pr" => {
                    let b = current()?;
                    branch(b.trim())?;
                    if matches!(b.trim(), "main" | "master") || value.trim().is_empty() {
                        return Err("Use a feature branch and title".into());
                    }
                    gh(&[
                        "pr",
                        "create",
                        "-R",
                        repo,
                        "--head",
                        b.trim(),
                        "--base",
                        "main",
                        "--title",
                        value,
                        "--body",
                        "",
                    ])
                }
                "reviewer" => {
                    branch(value)?;
                    let b = current()?;
                    branch(b.trim())?;
                    gh(&["pr", "edit", b.trim(), "-R", repo, "--add-reviewer", value])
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

fn origin(root: &Path, push: bool) -> Result<String, String> {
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
