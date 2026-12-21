//! Only called with a root resolved by the session registry. Git uses local
//! configuration (including hooks), so require a trusted repository.
use std::{
    path::{Component, Path, PathBuf},
    process::Command,
};

fn execute(root: &Path, program: &str, args: &[&str]) -> Result<String, String> {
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
    let out = cmd.output().map_err(|e| format!("{program}: {e}"))?;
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
}
