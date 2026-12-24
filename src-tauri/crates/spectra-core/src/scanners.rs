//! Security scanner reports (master brief §28, "security scanner results").
//!
//! A scanner runs as an ordinary verification check: the developer types
//! the command, and Spectra installs nothing. When its output is one of the
//! machine-readable reports below, the findings become located diagnostics
//! marked as security findings:
//!
//! * **SARIF 2.1.0**, the format GitHub code scanning reads, written by
//!   Semgrep (`--sarif`), Trivy (`--format sarif`), Gitleaks
//!   (`--report-format sarif --report-path -`), Checkov (`-o sarif`), CodeQL
//!   and others. A finding is placed at its first physical location.
//! * **`npm audit --json`** (report version 2): one finding per vulnerable
//!   package, on `package.json` for a direct dependency and on
//!   `package-lock.json` for one it pulls in.
//!
//! A scanner report is untrusted input like any tool output:
//! * locations outside the repository are dropped (by the caller's `map`);
//! * messages are cut to one line of [`MAX_MESSAGE`] characters, explanations and advice to [`MAX_ADVICE`];
//! * a link is kept only if it is a plain `https` address, and Spectra never opens it;
//! * a message that looks like it holds a credential is withheld. Secret
//!   scanners quote what they found, and that must not reach the screen or
//!   an agent prompt. Code snippets in a report are never read.
//!
//! Findings without a file location (some SARIF results) are not shown as
//! problems; they stay in the scanner's own report.
use serde_json::Value;

use crate::diagnostics::{Advice, Diagnostic, Risk, Severity, MAX_DIAGNOSTICS};

/// Longest finding message kept, in characters.
pub const MAX_MESSAGE: usize = 400;
/// Longest explanation or advice kept, in characters.
pub const MAX_ADVICE: usize = 800;
const MAX_LINK: usize = 300;
/// Advice kept for one report, in bytes: thousands of findings may each bring their rule's text.
const ADVICE_BUDGET: usize = 1_000_000;
const WITHHELD: &str =
    "Finding text withheld: it may contain a credential. See the scanner's own report.";

/// A recognised scanner report.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Report {
    /// The scanner(s) named in the report, e.g. "Semgrep" or "npm audit".
    pub tool: String,
    pub findings: Vec<Diagnostic>,
    /// Findings in the report that could not be placed in the repository.
    pub unplaced: Vec<Unplaced>,
    /// What the scanner itself says about getting through; `None` when it does not, or also tells of an error.
    pub success: Option<bool>,
}

/// A finding without a file in the repository, as far as it can be told from others.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Unplaced {
    pub code: Option<String>,
    pub message: String,
}

/// The report in `output`, if it is one of the formats above.
pub fn parse(output: &str, map: &dyn Fn(&str) -> Option<String>) -> Option<Report> {
    let text = output.trim();
    if !text.starts_with('{') {
        return None;
    }
    let v: Value = serde_json::from_str(text).ok()?;
    if v.get("runs").is_some_and(Value::is_array)
        && (v.get("version").and_then(Value::as_str) == Some("2.1.0")
            || v.get("$schema")
                .and_then(Value::as_str)
                .is_some_and(|s| s.contains("sarif")))
    {
        return Some(sarif(&v, map));
    }
    if v.get("auditReportVersion").and_then(Value::as_u64) == Some(2)
        && v.get("vulnerabilities").is_some_and(Value::is_object)
    {
        return Some(npm_audit(&v, map));
    }
    None
}

/// One line, at most [`MAX_MESSAGE`] characters, withheld if sensitive.
fn clean(text: &str) -> String {
    if crate::guardian::secret_like(text) {
        return WITHHELD.to_owned();
    }
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut short: String = line.chars().take(MAX_MESSAGE).collect();
    if short.len() < line.len() {
        short.push('…');
    }
    short
}

/// Several lines, without empty ones, at most [`MAX_ADVICE`] characters, withheld if sensitive.
fn prose(text: &str) -> Option<String> {
    if crate::guardian::secret_like(text) {
        return Some("Withheld: it may contain a credential. See the scanner's own report.".into());
    }
    let whole = text
        .lines()
        .map(|l| l.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    let mut short: String = whole.chars().take(MAX_ADVICE).collect();
    if short.len() < whole.len() {
        short.push('…');
    }
    (!short.is_empty()).then_some(short)
}

/// A plain web address: no credentials in it, nothing that could look like another one.
fn link(uri: &str) -> Option<String> {
    let rest = uri.strip_prefix("https://")?;
    let host = rest.split(['/', '?', '#']).next()?;
    let plain = uri.len() <= MAX_LINK
        && uri
            .chars()
            .all(|c| c.is_ascii_graphic() && !"\"<>\\^`{|}".contains(c));
    (plain && !host.is_empty() && !host.contains('@') && !crate::guardian::secret_like(uri))
        .then(|| uri.to_owned())
}

/// What there is of it, without what the message says already, and within the report's budget.
fn advice(
    message: &str,
    about: Option<&str>,
    help: Option<&str>,
    uri: Option<&str>,
    left: &mut usize,
) -> Option<Advice> {
    let new = |t: Option<&str>| t.filter(|t| clean(t) != message).and_then(prose);
    let about = new(about);
    let help = new(help).filter(|h| about.as_ref() != Some(h));
    let a = Advice {
        about,
        help,
        link: uri.and_then(link),
    };
    let size = [&a.about, &a.help, &a.link]
        .iter()
        .filter_map(|t| t.as_ref().map(String::len))
        .sum::<usize>();
    if size == 0 || size > *left {
        return None;
    }
    *left -= size;
    Some(a)
}

fn str_at<'a>(v: &'a Value, path: &str) -> Option<&'a str> {
    v.pointer(path).and_then(Value::as_str)
}

/// Percent-decode a URI path (`%20` and friends); invalid escapes stay as they are.
fn decode(uri: &str) -> String {
    let bytes = uri.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Some(b) = std::str::from_utf8(&bytes[i + 1..i + 3])
                .ok()
                .and_then(|h| u8::from_str_radix(h, 16).ok())
            {
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// A SARIF artifact URI as a path: `file://` URIs become local paths, and a
/// relative URI is joined to its `uriBaseId` when the report defines it.
fn sarif_path(uri: &str, base: Option<&str>, run: &Value) -> Option<String> {
    if uri.is_empty() {
        return None;
    }
    let local = |u: &str| -> Option<String> {
        if let Some(rest) = u.strip_prefix("file://") {
            // file:///abs, file:///C:/abs or file://host/share (refused).
            let rest = rest.strip_prefix('/').map(|r| {
                if r.as_bytes().get(1) == Some(&b':') {
                    r.to_owned()
                } else {
                    format!("/{r}")
                }
            })?;
            Some(decode(&rest))
        } else if u.contains("://") {
            None
        } else {
            Some(decode(u))
        }
    };
    if uri.contains("://") {
        return local(uri);
    }
    let base_uri = base.and_then(|b| str_at(run, &format!("/originalUriBaseIds/{b}/uri")));
    match base_uri.and_then(local) {
        Some(root) => Some(format!("{}/{}", root.trim_end_matches('/'), decode(uri))),
        None => local(uri),
    }
}

/// How serious a SARIF result is: the number GitHub code scanning reads (`security-severity`, a CVSS score) with
/// its limits, on the result or on its rule; without one, by the result's level.
fn risk(result: &Value, rule: Option<&Value>, level: &str) -> Risk {
    let score = [Some(result), rule].into_iter().flatten().find_map(|x| {
        let v = x.pointer("/properties/security-severity")?;
        v.as_f64().or_else(|| v.as_str()?.trim().parse().ok())
    });
    match (score, level) {
        (Some(n), _) if n >= 9.0 => Risk::Critical,
        (Some(n), _) if n >= 7.0 => Risk::High,
        (Some(n), _) if n >= 4.0 => Risk::Moderate,
        (Some(n), _) if n > 0.0 => Risk::Low,
        (_, "error") => Risk::High,
        (_, "warning") => Risk::Moderate,
        _ => Risk::Low,
    }
}

/// The rule of a SARIF result: from the component it names (rules may be in an extension, such as a CodeQL pack),
/// by its place there or by its id; else whichever component has a rule of that id.
fn sarif_rule<'a>(run: &'a Value, result: &Value) -> Option<&'a Value> {
    let extensions = run
        .pointer("/tool/extensions")
        .and_then(Value::as_array)
        .map_or(&[][..], Vec::as_slice);
    let driver = run.pointer("/tool/driver");
    let id = str_at(result, "/ruleId").or_else(|| str_at(result, "/rule/id"));
    let named = result.pointer("/rule/toolComponent");
    let component = match named {
        Some(c) => match c.get("index").and_then(Value::as_u64) {
            Some(i) => extensions.get(i as usize),
            None => ["/guid", "/name"].iter().find_map(|k| {
                let what = str_at(c, k)?;
                driver
                    .into_iter()
                    .chain(extensions)
                    .find(|x| str_at(x, k) == Some(what))
            }),
        },
        None => driver,
    };
    let rules = |c: &'a Value| c.get("rules").and_then(Value::as_array);
    let index = result
        .get("ruleIndex")
        .or_else(|| result.pointer("/rule/index"))
        .and_then(Value::as_u64);
    let placed = index.and_then(|i| rules(component?)?.get(i as usize));
    // A place that has another rule is not this one's. An id may go on below its rule's: "sqli/raw".
    let fits = |rule: &Value| !matches!(id.zip(str_at(rule, "/id")), Some((id, r)) if id != r && !id.starts_with(&format!("{r}/")));
    placed.filter(|r| fits(r)).or_else(|| {
        component
            .into_iter()
            .chain(driver)
            .chain(extensions)
            .find_map(|c| {
                rules(c)?
                    .iter()
                    .find(|x| id.is_some() && str_at(x, "/id") == id)
            })
    })
}

fn sarif(v: &Value, map: &dyn Fn(&str) -> Option<String>) -> Report {
    let mut budget = ADVICE_BUDGET;
    let mut told = Vec::new();
    let mut findings: Vec<Diagnostic> = Vec::new();
    let mut tools: Vec<String> = Vec::new();
    let mut unplaced = Vec::new();
    let mut said: Vec<Option<bool>> = Vec::new();
    for run in v["runs"].as_array().into_iter().flatten() {
        let tool = str_at(run, "/tool/driver/name")
            .unwrap_or("SARIF")
            .to_owned();
        if !tools.contains(&tool) {
            tools.push(tool.clone());
        }
        let before = said.len();
        for i in run
            .get("invocations")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let error = [
                "/toolExecutionNotifications",
                "/toolConfigurationNotifications",
            ]
            .iter()
            .filter_map(|k| i.pointer(k)?.as_array())
            .flatten()
            .any(|n| str_at(n, "/level") == Some("error"));
            let done = i.get("executionSuccessful").and_then(Value::as_bool);
            said.push(done.filter(|d| !d || !error));
        }
        if said.len() == before {
            said.push(None);
        }
        for r in run
            .get("results")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            // Suppressed findings and ones fixed since the baseline are not current.
            if r.get("suppressions")
                .and_then(Value::as_array)
                .is_some_and(|s| !s.is_empty())
                || str_at(r, "/baselineState") == Some("absent")
                // Nor are results that say that all is well.
                || matches!(
                    str_at(r, "/kind"),
                    Some("pass" | "notApplicable" | "informational")
                )
            {
                continue;
            }
            let rule = sarif_rule(run, r);
            let level = str_at(r, "/level")
                .or_else(|| rule.and_then(|x| str_at(x, "/defaultConfiguration/level")))
                .unwrap_or("warning");
            let severity = match level {
                "error" => Severity::Error,
                "warning" => Severity::Warning,
                _ => Severity::Note,
            };
            let message = str_at(r, "/message/text")
                .or_else(|| rule.and_then(|x| str_at(x, "/shortDescription/text")))
                .unwrap_or("Security finding");
            let message = clean(message);
            let code = Some(
                match str_at(r, "/ruleId").or_else(|| str_at(r, "/rule/id")) {
                    Some(id) => format!("{tool}: {}", clean(id)),
                    None => tool.clone(),
                },
            );
            let place = r.pointer("/locations/0/physicalLocation");
            let path = place.and_then(|p| {
                sarif_path(
                    str_at(p, "/artifactLocation/uri")?,
                    str_at(p, "/artifactLocation/uriBaseId"),
                    run,
                )
            });
            let Some(path) = path.as_deref().and_then(map) else {
                unplaced.push(Unplaced { code, message });
                continue;
            };
            let number = |k: &str| {
                place
                    .and_then(|p| p.pointer(&format!("/region/{k}")))
                    .and_then(Value::as_u64)
                    .and_then(|n| u32::try_from(n).ok())
                    .filter(|n| *n > 0)
            };
            let d = Diagnostic {
                path,
                line: number("startLine"),
                column: number("startColumn"),
                severity,
                message,
                code,
                security: true,
                risk: Some(risk(r, rule, level)),
                // Added at the end: once its budget is spent, a repeated result must still be the same one.
                advice: None,
            };
            if findings.len() >= MAX_DIAGNOSTICS || findings.contains(&d) {
                continue;
            }
            let of_rule = |k: &str| rule.and_then(|x| str_at(x, k));
            told.push(advice(
                &d.message,
                of_rule("/fullDescription/text").or_else(|| of_rule("/shortDescription/text")),
                str_at(r, "/fixes/0/description/text").or_else(|| of_rule("/help/text")),
                of_rule("/helpUri"),
                &mut budget,
            ));
            findings.push(d);
        }
    }
    for (d, advice) in findings.iter_mut().zip(told) {
        d.advice = advice;
    }
    Report {
        tool: if tools.is_empty() {
            "SARIF".into()
        } else {
            tools.join(", ")
        },
        findings,
        unplaced,
        success: if said.contains(&Some(false)) {
            Some(false)
        } else {
            (!said.is_empty() && !said.contains(&None)).then_some(true)
        },
    }
}

fn npm_audit(v: &Value, map: &dyn Fn(&str) -> Option<String>) -> Report {
    let mut budget = ADVICE_BUDGET;
    let mut findings = Vec::new();
    let mut unplaced = Vec::new();
    let vulns = v["vulnerabilities"].as_object().into_iter().flatten();
    for (name, x) in vulns {
        let level = str_at(x, "/severity").unwrap_or("info");
        let severity = match level {
            "critical" | "high" => Severity::Error,
            "moderate" => Severity::Warning,
            _ => Severity::Note,
        };
        let direct = x.get("isDirect").and_then(Value::as_bool).unwrap_or(false);
        let via = x
            .get("via")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let titles: Vec<&str> = via.iter().filter_map(|a| str_at(a, "/title")).collect();
        let through: Vec<&str> = via.iter().filter_map(Value::as_str).collect();
        let advisory = via
            .iter()
            .filter_map(|a| str_at(a, "/url"))
            .find_map(|u| u.rsplit('/').next().filter(|id| id.starts_with("GHSA-")));
        let what = match (titles.as_slice(), through.as_slice()) {
            ([only], _) => (*only).to_owned(),
            ([first, rest @ ..], _) => format!("{first} (and {} more)", rest.len()),
            ([], [_, ..]) => format!("vulnerable through {}", through.join(", ")),
            ([], []) => "vulnerable".to_owned(),
        };
        let fix = match x.get("fixAvailable") {
            Some(Value::Bool(true)) => ". A fix is available with npm audit fix".to_owned(),
            Some(f @ Value::Object(_)) => format!(
                ". Fixed by {} {}{}",
                str_at(f, "/name").unwrap_or(name),
                str_at(f, "/version").unwrap_or("?"),
                if f.get("isSemVerMajor").and_then(Value::as_bool) == Some(true) {
                    " (a major version change)"
                } else {
                    ""
                }
            ),
            _ => ". No fix available".to_owned(),
        };
        let file = if direct {
            "package.json"
        } else {
            "package-lock.json"
        };
        let message = clean(&format!(
            "{name} {}: {what}{fix}",
            str_at(x, "/range").unwrap_or("")
        ));
        let code = Some(match advisory {
            Some(id) => format!("npm audit: {level}, {id}"),
            None => format!("npm audit: {level}"),
        });
        let Some(path) = map(file) else {
            unplaced.push(Unplaced { code, message });
            continue;
        };
        if findings.len() >= MAX_DIAGNOSTICS {
            break;
        }
        // The message has the fix already, and the first title of several.
        let all = (titles.len() > 1).then(|| titles.join("\n"));
        let page = via.iter().find_map(|a| str_at(a, "/url"));
        let advice = advice(&message, all.as_deref(), None, page, &mut budget);
        findings.push(Diagnostic {
            path,
            line: None,
            column: None,
            severity,
            message,
            code,
            security: true,
            risk: Some(match level {
                "critical" => Risk::Critical,
                "high" => Risk::High,
                "moderate" => Risk::Moderate,
                _ => Risk::Low,
            }),
            advice,
        });
    }
    Report {
        tool: "npm audit".into(),
        findings,
        unplaced,
        success: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Confine to a pretend repository at /repo, like the checks' mapper.
    fn map(p: &str) -> Option<String> {
        let rel = p.strip_prefix("/repo/").unwrap_or(p);
        (!rel.starts_with('/') && !rel.split('/').any(|s| s == "..")).then(|| rel.to_owned())
    }

    #[test]
    fn sarif_findings_are_placed_and_kept_safe() {
        let report = r#"{
          "$schema": "https://json.schemastore.org/sarif-2.1.0.json",
          "version": "2.1.0",
          "runs": [{
            "tool": {"driver": {"name": "Semgrep", "rules": [
              {"id": "py.sqli", "shortDescription": {"text": "SQL built from input"},
               "fullDescription": {"text": "Input that reaches a query\ncan change it."},
               "help": {"text": "Use   parameters.\n\nNever join strings."}, "helpUri": "https://example.com/py.sqli",
               "defaultConfiguration": {"level": "error"}},
              {"id": "py.weak-hash", "fullDescription": {"text": "md5"}, "helpUri": "javascript:alert(1)",
               "defaultConfiguration": {"level": "note"}}
            ]}},
            "originalUriBaseIds": {"SRCROOT": {"uri": "file:///repo/"}},
            "results": [
              {"ruleId": "py.sqli", "ruleIndex": 0,
               "message": {"text": "User input   reaches\na query"},
               "locations": [{"physicalLocation": {
                 "artifactLocation": {"uri": "app/db%20layer.py", "uriBaseId": "SRCROOT"},
                 "region": {"startLine": 12, "startColumn": 5, "snippet": {"text": "password=hunter2"}}}}]},
              {"ruleId": "py.weak-hash", "level": "warning", "message": {"text": "md5"},
               "locations": [{"physicalLocation": {"artifactLocation": {"uri": "file:///repo/lib/h.py"}}}]},
              {"ruleId": "py.weak-hash", "message": {"text": "outside"},
               "locations": [{"physicalLocation": {"artifactLocation": {"uri": "file:///etc/passwd"}}}]},
              {"ruleId": "py.weak-hash", "message": {"text": "remote"},
               "locations": [{"physicalLocation": {"artifactLocation": {"uri": "https://example.com/x.py"}}}]},
              {"ruleId": "py.weak-hash", "message": {"text": "nowhere"}},
              {"ruleId": "py.sqli", "kind": "pass", "message": {"text": "no SQL here"},
               "locations": [{"physicalLocation": {"artifactLocation": {"uri": "app/x.py"}}}]},
              {"ruleId": "py.sqli", "message": {"text": "suppressed"}, "suppressions": [{"kind": "inSource"}],
               "locations": [{"physicalLocation": {"artifactLocation": {"uri": "app/x.py"}}}]},
              {"ruleId": "py.sqli", "message": {"text": "fixed"}, "baselineState": "absent",
               "locations": [{"physicalLocation": {"artifactLocation": {"uri": "app/x.py"}}}]}
            ]
          }, {
            "tool": {"driver": {"name": "Gitleaks"}},
            "results": [{"ruleId": "generic-api-key",
              "message": {"text": "generic-api-key has detected secret: SYNTHETIC_SECRET"},
              "locations": [{"physicalLocation": {"artifactLocation": {"uri": "config/.env"},
                "region": {"startLine": 3}}}]}]
          }]
        }"#;
        // A synthetic value assembled at run time, so the source holds nothing
        // secret scanners would report.
        let secret = ["sk", "abc123"].join("-");
        let report = report.replace("SYNTHETIC_SECRET", &format!("{}={secret}", "api_key"));
        let r = parse(&report, &map).unwrap();
        assert_eq!(r.tool, "Semgrep, Gitleaks");
        assert_eq!(r.unplaced.len(), 3, "outside, remote and no location");
        assert_eq!(r.findings.len(), 3);
        let sqli = &r.findings[0];
        assert_eq!(
            (sqli.path.as_str(), sqli.line, sqli.column, sqli.severity),
            ("app/db layer.py", Some(12), Some(5), Severity::Error)
        );
        assert_eq!(sqli.message, "User input reaches a query");
        assert_eq!(sqli.code.as_deref(), Some("Semgrep: py.sqli"));
        assert!(sqli.security);
        let told = sqli.advice.as_ref().unwrap();
        assert_eq!(
            told.about.as_deref(),
            Some("Input that reaches a query\ncan change it.")
        );
        assert_eq!(
            told.help.as_deref(),
            Some("Use parameters.\nNever join strings.")
        );
        assert_eq!(told.link.as_deref(), Some("https://example.com/py.sqli"));
        assert_eq!(
            r.findings[1].advice, None,
            "only what the message says, and no web page"
        );
        let hash = &r.findings[1];
        assert_eq!(
            (hash.path.as_str(), hash.line, hash.severity),
            ("lib/h.py", None, Severity::Warning)
        );
        let leak = &r.findings[2];
        assert_eq!(leak.message, WITHHELD);
        assert!(!format!("{r:?}").contains(&secret) && !format!("{r:?}").contains("hunter2"));
    }

    #[test]
    fn a_report_says_that_its_scanner_got_through_only_without_errors() {
        let said = |run: &str| {
            let report = format!(
                r#"{{"version": "2.1.0", "runs": [{{"tool": {{"driver": {{"name": "T"}}}}, {run} "results": []}}]}}"#
            );
            parse(&report, &map).unwrap().success
        };
        let done = r#""executionSuccessful": true"#;
        assert_eq!(said(""), None);
        assert_eq!(
            said(&format!(r#""invocations": [{{{done}}}],"#)),
            Some(true)
        );
        // Semgrep says that it did whatever happened, and tells of its errors beside it.
        for (level, success) in [("error", None), ("warning", Some(true))] {
            let run = format!(
                r#""invocations": [{{{done}, "toolExecutionNotifications": [{{"level": "{level}"}}]}}],"#
            );
            assert_eq!(said(&run), success);
        }
    }

    #[test]
    fn sarif_rules_of_an_extension_and_a_failed_run_are_read() {
        let result = |rule: &str| {
            format!(
                r#"{{"level": "error", "message": {{"text": "m"}}, {rule},
                 "locations": [{{"physicalLocation": {{"artifactLocation": {{"uri": "a.js"}}}}}}]}}"#
            )
        };
        // Named by its component, by its id alone, and by a place that is the driver's.
        for (rule, risk) in [
            (
                r#""ruleId": "js/sqli", "rule": {"id": "js/sqli", "index": 1, "toolComponent": {"index": 0}}"#,
                Risk::Critical,
            ),
            (
                r#""rule": {"index": 1, "toolComponent": {"name": "pack"}}"#,
                Risk::Critical,
            ),
            (r#""ruleId": "js/sqli", "ruleIndex": 0"#, Risk::Critical),
            (r#""ruleId": "own", "ruleIndex": 0"#, Risk::Low),
            (r#""ruleId": "unknown""#, Risk::High),
        ] {
            let report = format!(
                r#"{{"version": "2.1.0", "runs": [{{
                  "tool": {{"driver": {{"name": "CodeQL", "rules": [
                      {{"id": "own", "properties": {{"security-severity": "1.0"}}}}]}},
                    "extensions": [{{"name": "pack", "rules": [{{"id": "js/other"}},
                      {{"id": "js/sqli", "properties": {{"security-severity": "9.8"}}}}]}}]}},
                  "invocations": [{{"executionSuccessful": true}}, {{"executionSuccessful": false}}],
                  "results": [{}]}}]}}"#,
                result(rule)
            );
            let r = parse(&report, &map).unwrap();
            assert_eq!(r.success, Some(false));
            assert_eq!(r.findings[0].risk, Some(risk), "{rule}");
        }
    }

    #[test]
    fn npm_audit_findings_name_the_package_and_fix() {
        // Shape of `npm audit --json` from npm 10 (trimmed).
        let report = r#"{"auditReportVersion": 2, "vulnerabilities": {
          "lodash": {"name": "lodash", "severity": "high", "isDirect": true, "range": "<=4.17.23",
            "via": [{"title": "Command Injection in lodash", "url": "https://github.com/advisories/GHSA-35jh-r3h4-6jhm"},
                    {"title": "Prototype Pollution in lodash", "url": "https://github.com/advisories/GHSA-p6mc-m468-83gw"}],
            "fixAvailable": {"name": "lodash", "version": "4.18.1", "isSemVerMajor": false}},
          "deep": {"name": "deep", "severity": "moderate", "isDirect": false, "range": "1.0.0",
            "via": ["minimist"], "fixAvailable": true},
          "low": {"name": "low", "severity": "low", "isDirect": false, "via": [], "fixAvailable": false}
        }, "metadata": {}}"#;
        let r = parse(report, &map).unwrap();
        assert_eq!(r.tool, "npm audit");
        let by = |n: &str| {
            r.findings
                .iter()
                .find(|d| d.message.starts_with(n))
                .unwrap()
        };
        let l = by("lodash");
        assert_eq!(
            (l.path.as_str(), l.severity),
            ("package.json", Severity::Error)
        );
        assert_eq!(
            l.message,
            "lodash <=4.17.23: Command Injection in lodash (and 1 more). Fixed by lodash 4.18.1"
        );
        assert_eq!(
            l.code.as_deref(),
            Some("npm audit: high, GHSA-35jh-r3h4-6jhm")
        );
        let told = l.advice.as_ref().unwrap();
        assert_eq!(
            told.about.as_deref(),
            Some("Command Injection in lodash\nPrototype Pollution in lodash")
        );
        assert!(told
            .link
            .as_deref()
            .unwrap()
            .ends_with("GHSA-35jh-r3h4-6jhm"));
        assert_eq!(by("deep").advice, None);
        let d = by("deep");
        assert_eq!(
            (d.path.as_str(), d.severity),
            ("package-lock.json", Severity::Warning)
        );
        assert!(
            d.message.contains("vulnerable through minimist")
                && d.message.contains("npm audit fix")
        );
        assert_eq!(by("low").severity, Severity::Note);
    }

    #[test]
    fn other_output_is_not_a_report() {
        for text in [
            "",
            "src/a.rs:1:1: error: x",
            "{not json",
            r#"{"runs": "nope", "version": "2.1.0"}"#,
            r#"{"version": "2.1.0"}"#,
            r#"{"auditReportVersion": 1, "vulnerabilities": {}}"#,
        ] {
            assert!(parse(text, &map).is_none(), "{text}");
        }
        assert_eq!(decode("a%2Fb%zz%4"), "a/b%zz%4");
        let long = "x".repeat(MAX_MESSAGE + 50);
        assert!(clean(&long).ends_with('…'));
    }

    #[test]
    fn a_finding_is_as_serious_as_its_scanner_says() {
        let report = r#"{"version": "2.1.0", "runs": [{
          "tool": {"driver": {"name": "Scan", "rules": [
            {"id": "a", "properties": {"security-severity": "9.8"}},
            {"id": "b", "properties": {"security-severity": 7.1}}
          ]}},
          "results": [
            {"ruleId": "a", "level": "note", "message": {"text": "1"}, "locations": [{"physicalLocation": {"artifactLocation": {"uri": "x"}}}]},
            {"ruleId": "b", "message": {"text": "2"}, "locations": [{"physicalLocation": {"artifactLocation": {"uri": "x"}}}]},
            {"ruleId": "b", "properties": {"security-severity": "2"}, "message": {"text": "3"}, "locations": [{"physicalLocation": {"artifactLocation": {"uri": "x"}}}]},
            {"level": "error", "message": {"text": "4"}, "locations": [{"physicalLocation": {"artifactLocation": {"uri": "x"}}}]},
            {"message": {"text": "5"}, "locations": [{"physicalLocation": {"artifactLocation": {"uri": "x"}}}]}
          ]}]}"#;
        let risks: Vec<_> = parse(report, &map)
            .unwrap()
            .findings
            .iter()
            .map(|d| d.risk.unwrap())
            .collect();
        assert_eq!(
            risks,
            [
                Risk::Critical,
                Risk::High,
                Risk::Low,
                Risk::High,
                Risk::Moderate
            ]
        );
        let audit = r#"{"auditReportVersion": 2, "vulnerabilities": {
          "a": {"severity": "critical", "isDirect": true}, "b": {"severity": "low", "isDirect": true}}}"#;
        let risks: Vec<_> = parse(audit, &map)
            .unwrap()
            .findings
            .iter()
            .map(|d| d.risk.unwrap())
            .collect();
        assert_eq!(risks, [Risk::Critical, Risk::Low]);
    }

    #[test]
    fn advice_is_bounded_and_its_link_is_plain() {
        for bad in [
            "http://example.com/x",
            "https://user:pw@example.com/x",
            "https://",
            "https://example.com/a b",
            "https://ex\u{430}mple.com/",
        ] {
            assert_eq!(link(bad), None, "{bad}");
        }
        let key = ["AKIA", "IOSFODNN7EXAMPLE"].concat();
        assert!(!prose(&format!("rotate {key}")).unwrap().contains(&key));
        assert_eq!(
            prose(&"é".repeat(2000)).unwrap().chars().count(),
            MAX_ADVICE + 1
        );
        let mut left = 10;
        assert!(advice("m", Some("eight ch"), None, None, &mut left).is_some());
        assert_eq!(advice("m", Some("eight ch"), None, None, &mut left), None);
    }

    #[test]
    fn a_repeated_result_is_one_finding_also_when_the_advice_is_spent() {
        let n = 700;
        let text = "x".repeat(MAX_ADVICE);
        let rules: Vec<_> = (0..n)
            .map(|i| {
                serde_json::json!({"id": format!("r{i}"),
                    "fullDescription": {"text": format!("{i} {text}")}, "help": {"text": format!("h{i} {text}")}})
            })
            .collect();
        let results: Vec<_> = (0..n)
            .map(|i| {
                serde_json::json!({"ruleId": format!("r{i}"), "message": {"text": "m"},
                    "locations": [{"physicalLocation": {"artifactLocation": {"uri": "a.js"}}}]})
            })
            .collect();
        let run = serde_json::json!({"tool": {"driver": {"name": "S", "rules": rules}}, "results": results});
        let report = serde_json::json!({"version": "2.1.0", "runs": [run, run]}).to_string();
        let r = parse(&report, &map).unwrap();
        assert_eq!(r.findings.len(), n);
        assert!(r.findings[0].advice.is_some() && r.findings[n - 1].advice.is_none());
    }
}
