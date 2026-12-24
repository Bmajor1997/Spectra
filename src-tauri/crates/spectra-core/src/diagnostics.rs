//! Problem matchers: turn the output of a verification command (compiler,
//! type checker, linter, test runner) into located diagnostics.
//!
//! Only formats that state a file location are recognised; everything else
//! stays in the raw output, which Spectra shows as evidence. Nothing here
//! guesses: a line that does not match a known format is not a diagnostic.
//!
//! Recognised formats:
//! * `path(line,col): error TS2322: message` (TypeScript `tsc`)
//! * `path:line:col: [error|warning|note][[code]]: message` (gcc, clang,
//!   `go vet`, mypy, ruff, `cargo --message-format short`, `eslint -f unix`)
//! * rustc / cargo human output: `error[E0308]: message` then `--> path:line:col`
//! * eslint "stylish": a file line followed by `  line:col  error  message  rule`
//! * Python tracebacks: `File "path", line N` (the innermost frame in the repository)
//! * pytest summaries: `FAILED path::test - reason`
//! * Rust panics: `thread 'name' panicked at path:line:col:` then the message

use serde::{Deserialize, Serialize};

/// Most diagnostics kept from one run.
pub const MAX_DIAGNOSTICS: usize = 2000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Severity {
    Error,
    Warning,
    Note,
}

/// How serious a security finding is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Risk {
    Low,
    Moderate,
    High,
    Critical,
}

impl Risk {
    pub fn name(self) -> &'static str {
        match self {
            Risk::Low => "low",
            Risk::Moderate => "moderate",
            Risk::High => "high",
            Risk::Critical => "critical",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostic {
    /// Repository-relative path, `/`-separated.
    pub path: String,
    pub line: Option<u32>,
    pub column: Option<u32>,
    pub severity: Severity,
    pub message: String,
    pub code: Option<String>,
    /// From a security scanner's report (see [`crate::scanners`]).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub security: bool,
    /// For a security finding: as serious as its scanner says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub risk: Option<Risk>,
    /// For a security finding: what else its scanner says about it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub advice: Option<Advice>,
}

/// A scanner's own words on a finding: shown as such, never followed or run.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Advice {
    /// What the weakness is, beyond the message.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub about: Option<String>,
    /// How it says to deal with it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub help: Option<String>,
    /// Its page about the rule or the advisory (`https` only).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
}

/// Remove ANSI escape sequences (colour codes) from tool output.
pub fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            if chars.peek() == Some(&'[') {
                chars.next();
                // CSI: parameters, then one final byte in @..~
                for c in chars.by_ref() {
                    if ('@'..='~').contains(&c) {
                        break;
                    }
                }
            } else {
                chars.next();
            }
        } else {
            out.push(c);
        }
    }
    out
}

fn severity_word(s: &str) -> Option<Severity> {
    match s.trim().to_ascii_lowercase().as_str() {
        "error" | "fatal error" | "fatal" => Some(Severity::Error),
        "warning" | "warn" => Some(Severity::Warning),
        "note" | "info" | "help" | "hint" => Some(Severity::Note),
        _ => None,
    }
}

fn num(s: &str) -> Option<u32> {
    let s = s.trim();
    (!s.is_empty() && s.len() <= 9 && s.bytes().all(|b| b.is_ascii_digit()))
        .then(|| s.parse().ok())
        .flatten()
}

/// `word[code]` or `word` → (severity, code)
fn severity_and_code(head: &str) -> Option<(Severity, Option<String>)> {
    let head = head.trim();
    if let Some(open) = head.find('[') {
        if head.ends_with(']') {
            let sev = severity_word(&head[..open])?;
            let code = &head[open + 1..head.len() - 1];
            return Some((sev, (!code.is_empty()).then(|| code.to_string())));
        }
    }
    severity_word(head).map(|s| (s, None))
}

/// `path(line,col): error TS1234: message`. The path is as reported (unmapped).
fn tsc(line: &str) -> Option<Diagnostic> {
    let close = line.find("): ")?;
    let open = line[..close].rfind('(')?;
    let mut lc = line[open + 1..close].split(',');
    let (l, c) = (num(lc.next()?)?, num(lc.next()?)?);
    let rest = &line[close + 3..];
    let (head, message) = rest.split_once(": ")?;
    let mut words = head.split_whitespace();
    let sev = severity_word(words.next()?)?;
    let code = words.next().map(str::to_string);
    Some(Diagnostic {
        path: line[..open].to_string(),
        line: Some(l),
        column: Some(c),
        severity: sev,
        message: message.trim().to_string(),
        code,
        security: false,
        risk: None,
        advice: None,
    })
}

/// `path:line[:col]: [severity[code]:] message`. Windows drive letters
/// (`C:\x.c:3:4: …`) are handled by skipping a leading `X:`. Without a
/// stated severity the line counts as an error. The path is unmapped.
fn gnu(line: &str) -> Option<Diagnostic> {
    let skip =
        if line.len() > 2 && line.as_bytes()[1] == b':' && line.as_bytes()[0].is_ascii_alphabetic()
        {
            2
        } else {
            0
        };
    let mut parts = line[skip..].splitn(4, ':');
    let path = format!("{}{}", &line[..skip], parts.next()?);
    if path.trim().is_empty() || path.contains(char::is_whitespace) && !path.contains('/') {
        return None;
    }
    let l = num(parts.next()?)?;
    let third = parts.next()?;
    let (col, rest) = match num(third) {
        Some(c) => (Some(c), parts.next().unwrap_or("").to_string()),
        None => (
            None,
            match parts.next() {
                Some(r) => format!("{third}:{r}"),
                None => third.to_string(),
            },
        ),
    };
    let rest = rest.trim();
    // Optional "severity[code]: message"
    if let Some((head, msg)) = rest.split_once(": ") {
        if let Some((sev, code)) = severity_and_code(head) {
            return Some(Diagnostic {
                path,
                line: Some(l),
                column: col,
                severity: sev,
                message: msg.trim().to_string(),
                code,
                security: false,
                risk: None,
                advice: None,
            });
        }
    }
    if let Some(sev) = rest.strip_suffix(':').and_then(severity_word) {
        return Some(Diagnostic {
            path,
            line: Some(l),
            column: col,
            severity: sev,
            message: String::new(),
            code: None,
            security: false,
            risk: None,
            advice: None,
        });
    }
    // eslint -f unix: "message [Error/rule]"
    if let Some(open) = rest.rfind(" [") {
        if rest.ends_with(']') {
            let tag = &rest[open + 2..rest.len() - 1];
            let (sev, rule) = tag.split_once('/').unwrap_or((tag, ""));
            if let Some(sev) = severity_word(sev) {
                let code = (!rule.is_empty()).then(|| rule.to_string());
                return Some(Diagnostic {
                    path,
                    line: Some(l),
                    column: col,
                    severity: sev,
                    message: rest[..open].trim().to_string(),
                    code,
                    security: false,
                    risk: None,
                    advice: None,
                });
            }
        }
    }
    // A clock prefix such as 12:30:01 is ambiguous with a numeric filename.
    // Require explicit severity for bare numbers, even with a permissive mapper.
    if path.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    (!rest.is_empty()).then(|| Diagnostic {
        path,
        line: Some(l),
        column: col,
        severity: Severity::Error,
        message: rest.to_string(),
        code: None,
        security: false,
        risk: None,
        advice: None,
    })
}

/// Parse tool output. `map` turns a reported path into a repository-relative
/// one, or `None` for paths outside the repository (those are dropped).
pub fn parse_output(output: &str, map: &dyn Fn(&str) -> Option<String>) -> Vec<Diagnostic> {
    let text = strip_ansi(output);
    let mut out: Vec<Diagnostic> = Vec::new();
    let push = |out: &mut Vec<Diagnostic>, d: Diagnostic| {
        if out.len() < MAX_DIAGNOSTICS && !out.contains(&d) {
            out.push(d);
        }
    };
    // rustc: header waiting for its `-->` location
    let mut rust_head: Option<(Severity, Option<String>, String)> = None;
    // eslint stylish: current file
    let mut stylish_file: Option<String> = None;
    // Python traceback: innermost in-repo frame so far
    let mut py_frame: Option<(String, u32)> = None;
    // Rust panic: location waiting for its message on the next line
    let mut panic_at: Option<(String, u32, Option<u32>, String)> = None;

    for raw in text.lines() {
        let line = raw.trim_end();
        let trimmed = line.trim_start();

        if let Some((path, l, c, thread)) = panic_at.take() {
            let message = if thread.is_empty() {
                trimmed.to_string()
            } else {
                format!("{thread} panicked: {trimmed}")
            };
            push(
                &mut out,
                Diagnostic {
                    path,
                    line: Some(l),
                    column: c,
                    severity: Severity::Error,
                    message,
                    code: None,
                    security: false,
                    risk: None,
                    advice: None,
                },
            );
        }
        if let Some(rest) = trimmed.strip_prefix("thread '") {
            if let Some((name, after)) = rest.split_once('\'') {
                if let Some(loc) = after.split_once("panicked at ").map(|(_, l)| l) {
                    // New form: `panicked at path:l:c:` with the message next.
                    if let Some(loc) = loc.strip_suffix(':') {
                        let mut it = loc.rsplitn(3, ':');
                        let (c, l, p) = (it.next(), it.next(), it.next());
                        if let (Some(p), Some(l)) = (p, l.and_then(num)) {
                            if let Some(path) = map(p) {
                                panic_at = Some((path, l, c.and_then(num), name.to_string()));
                            }
                        }
                    }
                    continue;
                }
            }
        }

        // rustc location line
        if let Some(loc) = trimmed.strip_prefix("--> ") {
            if let Some((sev, code, msg)) = rust_head.take() {
                let mut it = loc.rsplitn(3, ':');
                let (c, l, p) = (it.next(), it.next(), it.next());
                if let (Some(p), Some(l)) = (p, l.and_then(num)) {
                    if let Some(path) = map(p) {
                        push(
                            &mut out,
                            Diagnostic {
                                path,
                                line: Some(l),
                                column: c.and_then(num),
                                severity: sev,
                                message: msg,
                                code,
                                security: false,
                                risk: None,
                                advice: None,
                            },
                        );
                    }
                }
            }
            continue;
        }
        // rustc header (no location on the same line)
        if !line.starts_with(' ') {
            if let Some((head, msg)) = line.split_once(": ") {
                if !head.contains(':') && !head.contains('(') {
                    if let Some((sev, code)) = severity_and_code(head) {
                        if sev != Severity::Note
                            && !msg.starts_with("aborting due to")
                            && !msg.starts_with("could not compile")
                        {
                            rust_head = Some((sev, code, msg.trim().to_string()));
                        }
                        continue;
                    }
                }
            }
        }

        // pytest summary
        if let Some(rest) = line
            .strip_prefix("FAILED ")
            .or_else(|| line.strip_prefix("ERROR "))
        {
            let (target, reason) = rest.split_once(" - ").unwrap_or((rest, "test failed"));
            let file = target.split("::").next().unwrap_or(target);
            if let Some(path) = map(file) {
                let name = target.split_once("::").map(|(_, t)| t).unwrap_or("");
                let message = if name.is_empty() {
                    reason.to_string()
                } else {
                    format!("{name}: {reason}")
                };
                push(
                    &mut out,
                    Diagnostic {
                        path,
                        line: None,
                        column: None,
                        severity: Severity::Error,
                        message,
                        code: None,
                        security: false,
                        risk: None,
                        advice: None,
                    },
                );
            }
            continue;
        }

        // Python traceback frames: remember the innermost frame inside the repo.
        if let Some(rest) = trimmed.strip_prefix("File \"") {
            if let Some((file, tail)) = rest.split_once('"') {
                let l = tail
                    .trim_start_matches(", line ")
                    .split(',')
                    .next()
                    .and_then(num);
                if let (Some(path), Some(l)) = (map(file), l) {
                    py_frame = Some((path, l));
                }
            }
            continue;
        }
        if let Some((path, l)) = py_frame.as_ref() {
            // The exception line ends a traceback: "ValueError: message"
            if !line.starts_with(' ') && !line.is_empty() {
                if let Some((exc, msg)) = line.split_once(": ") {
                    if !exc.contains(' ')
                        && (exc.ends_with("Error")
                            || exc.ends_with("Exception")
                            || exc.ends_with("Exit"))
                    {
                        push(
                            &mut out,
                            Diagnostic {
                                path: path.clone(),
                                line: Some(*l),
                                column: None,
                                severity: Severity::Error,
                                message: format!("{exc}: {}", msg.trim()),
                                code: None,
                                security: false,
                                risk: None,
                                advice: None,
                            },
                        );
                        py_frame = None;
                        continue;
                    }
                }
                if line.starts_with("Traceback") {
                    py_frame = None;
                }
            }
        }

        // eslint stylish row under a file heading
        if let Some(file) = stylish_file.as_ref() {
            if line.starts_with(' ') {
                let cols: Vec<&str> = trimmed.splitn(2, char::is_whitespace).collect();
                if let [lc, rest] = cols[..] {
                    if let Some((l, c)) = lc.split_once(':') {
                        if let (Some(l), Some(c)) = (num(l), num(c)) {
                            let rest = rest.trim_start();
                            let (sev, rest) =
                                rest.split_once(char::is_whitespace).unwrap_or((rest, ""));
                            if let Some(sev) = severity_word(sev) {
                                let rest = rest.trim();
                                // the rule id is separated from the message by 2+ spaces
                                let (message, code) = match rest.rfind("  ") {
                                    Some(i) => (
                                        rest[..i].trim().to_string(),
                                        Some(rest[i..].trim().to_string()),
                                    ),
                                    None => (rest.to_string(), None),
                                };
                                push(
                                    &mut out,
                                    Diagnostic {
                                        path: file.clone(),
                                        line: Some(l),
                                        column: Some(c),
                                        severity: sev,
                                        message,
                                        code,
                                        security: false,
                                        risk: None,
                                        advice: None,
                                    },
                                );
                                continue;
                            }
                        }
                    }
                }
            } else if !line.is_empty() {
                stylish_file = None;
            }
        }

        if let Some(d) = tsc(line) {
            if let Some(path) = map(&d.path) {
                push(&mut out, Diagnostic { path, ..d });
            }
            continue;
        }
        if let Some(d) = gnu(line) {
            if let Some(path) = map(&d.path) {
                push(&mut out, Diagnostic { path, ..d });
                continue;
            }
        }
        // A bare path line can start an eslint stylish block.
        if !line.starts_with(' ') && !line.contains(": ") {
            if let Some(path) = map(trimmed) {
                stylish_file = Some(path);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo(p: &str) -> Option<String> {
        let p = p.trim().strip_prefix("/repo/").unwrap_or(p.trim());
        let p = p.strip_prefix("./").unwrap_or(p);
        // Pretend these exist in the repository.
        [
            "src/a.ts",
            "src/main.rs",
            "app/x.py",
            "tests/test_x.py",
            "lib/b.c",
            "src/c.js",
        ]
        .contains(&p)
        .then(|| p.to_string())
    }

    fn one(out: &str) -> Diagnostic {
        let d = parse_output(out, &repo);
        assert_eq!(d.len(), 1, "{d:?}");
        d.into_iter().next().unwrap()
    }

    #[test]
    fn typescript() {
        let d =
            one("src/a.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.\n");
        assert_eq!(
            (d.path.as_str(), d.line, d.column, d.severity),
            ("src/a.ts", Some(3), Some(7), Severity::Error)
        );
        assert_eq!(d.code.as_deref(), Some("TS2322"));
        assert!(d.message.starts_with("Type 'string'"));
    }

    #[test]
    fn rust_panics() {
        let d = one("thread 'tests::adds' (812) panicked at src/main.rs:12:5:\nassertion `left == right` failed\n  left: 1\n");
        assert_eq!(
            (d.path.as_str(), d.line, d.column, d.severity),
            ("src/main.rs", Some(12), Some(5), Severity::Error)
        );
        assert_eq!(
            d.message,
            "tests::adds panicked: assertion `left == right` failed"
        );
        // Outside the repository: nothing, and the next line is not taken as a message.
        assert!(parse_output(
            "thread 'main' panicked at /rustc/abc/library/core/src/x.rs:1:1:\nboom\n",
            &repo
        )
        .is_empty());
    }

    #[test]
    fn gnu_style_and_absolute_paths() {
        let d = one("/repo/lib/b.c:12:5: warning: unused variable 'x' [-Wunused-variable]\n");
        assert_eq!(
            (d.path.as_str(), d.line, d.column, d.severity),
            ("lib/b.c", Some(12), Some(5), Severity::Warning)
        );
        let d = one("src/main.rs:4:9: error[E0308]: mismatched types\n");
        assert_eq!(d.code.as_deref(), Some("E0308"));
        assert_eq!(d.message, "mismatched types");
    }

    #[test]
    fn eslint_unix_and_stylish() {
        let d =
            one("src/c.js:1:7: 'x' is assigned a value but never used. [Error/no-unused-vars]\n");
        assert_eq!(
            (d.severity, d.code.as_deref()),
            (Severity::Error, Some("no-unused-vars"))
        );
        assert_eq!(d.message, "'x' is assigned a value but never used.");
        let out = "\n/repo/src/c.js\n  1:7  error    'x' is assigned a value but never used  no-unused-vars\n  2:1  warning  Unexpected console statement            no-console\n\n✖ 2 problems (1 error, 1 warning)\n";
        let d = parse_output(out, &repo);
        assert_eq!(d.len(), 2, "{d:?}");
        assert_eq!(
            (d[1].line, d[1].severity, d[1].code.as_deref()),
            (Some(2), Severity::Warning, Some("no-console"))
        );
        assert_eq!(d[0].message, "'x' is assigned a value but never used");
    }

    #[test]
    fn rustc_human_output() {
        let out = "\u{1b}[0m\u{1b}[1m\u{1b}[38;5;9merror[E0425]\u{1b}[0m: cannot find value `y` in this scope\n --> src/main.rs:2:13\n  |\n2 |     let x = y;\n  |             ^ not found\n\nerror: aborting due to 1 previous error\n";
        let d = one(out);
        assert_eq!(
            (d.path.as_str(), d.line, d.column),
            ("src/main.rs", Some(2), Some(13))
        );
        assert_eq!(d.message, "cannot find value `y` in this scope");
    }

    #[test]
    fn python_traceback_and_pytest() {
        let out = "Traceback (most recent call last):\n  File \"/usr/lib/python3/runpy.py\", line 1, in <module>\n  File \"/repo/app/x.py\", line 9, in main\n    raise ValueError('bad')\nValueError: bad\n";
        let d = one(out);
        assert_eq!((d.path.as_str(), d.line), ("app/x.py", Some(9)));
        assert_eq!(d.message, "ValueError: bad");
        let d = one("FAILED tests/test_x.py::test_add - assert 1 == 2\n");
        assert_eq!(
            (d.path.as_str(), d.message.as_str()),
            ("tests/test_x.py", "test_add: assert 1 == 2")
        );
    }

    #[test]
    fn clock_prefix_is_not_a_file_location() {
        let map = |s: &str| Some(s.to_owned());
        assert!(parse_output("12:30:01 [vite] page reload\n9:23:41.300 ready", &map).is_empty());
        assert_eq!(parse_output("12:30: error: explicit", &map).len(), 1);
    }

    #[test]
    fn unrecognised_and_outside_lines_are_not_diagnostics() {
        let out = "Compiling spectra v0.1.0\nhttp://localhost:1420/\n12:30:01 [vite] page reload\n/etc/passwd:1:1: error: nope\nnode_modules/x/y.js:1:1: error: dep\n";
        assert!(parse_output(out, &repo).is_empty());
    }
}
