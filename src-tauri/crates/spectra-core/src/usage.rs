//! Resource usage of agent runs (master brief §18 "Resource usage", H2).
//!
//! Two kinds of number, kept apart:
//! - **Measured** by Spectra from the operating system: CPU time, memory and
//!   process count of the run's process tree, and the bytes it wrote.
//! - **Reported** by the agent's CLI in its own output: tokens and, for Claude
//!   Code, its cost estimate. Spectra does not check these.
//!
//! This module holds the platform-independent parts: parsing Linux
//! `/proc/<pid>/stat`, choosing a run's processes, totals and peaks, and
//! reading the CLIs' usage reports. Sampling itself is in the desktop app.
use serde::Serialize;

/// Per-run memory ceilings the developer can choose, in MiB; 0 is off.
pub const MEMORY_CEILINGS_MIB: [u64; 5] = [0, 1024, 2048, 4096, 8192];

/// One process, from `/proc/<pid>/stat`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Proc {
    pub pid: u32,
    pub ppid: u32,
    pub pgrp: u32,
    /// User and system time of the process and of its children it has waited
    /// for, in clock ticks.
    pub cpu_ticks: u64,
    pub rss_pages: u64,
}

/// Parse one `/proc/<pid>/stat` line. The command name is in parentheses and
/// may itself contain spaces and parentheses, so fields are counted from the
/// last `)`.
pub fn parse_stat(text: &str) -> Option<Proc> {
    let open = text.find(" (")?;
    let close = text.rfind(')')?;
    let pid = text[..open].trim().parse().ok()?;
    // After the name: state(3) ppid(4) pgrp(5) … utime(14) stime(15)
    // cutime(16) cstime(17) … rss(24), numbered as in proc(5).
    let rest: Vec<&str> = text.get(close + 1..)?.split_whitespace().collect();
    let field = |n: usize| rest.get(n - 3).and_then(|v| v.parse::<i64>().ok());
    let ticks = [14, 15, 16, 17]
        .iter()
        .map(|&n| field(n).map(|v| v.max(0) as u64))
        .sum::<Option<u64>>()?;
    Some(Proc {
        pid,
        ppid: u32::try_from(field(4)?).ok()?,
        pgrp: u32::try_from(field(5)?).ok()?,
        cpu_ticks: ticks,
        rss_pages: field(24)?.max(0) as u64,
    })
}

/// A run's processes: its process group (the leader's id) and every
/// descendant of the leader, which also covers children that started a new
/// session (an isolated run's sandbox does). A process that left the group
/// and lost its parent is not found.
pub fn tree(procs: &[Proc], leader: u32) -> Vec<&Proc> {
    let mut chosen: Vec<u32> = procs
        .iter()
        .filter(|p| p.pid == leader || p.pgrp == leader)
        .map(|p| p.pid)
        .collect();
    if chosen.is_empty() {
        return vec![];
    }
    loop {
        let before = chosen.len();
        for p in procs {
            if !chosen.contains(&p.pid) && chosen.contains(&p.ppid) {
                chosen.push(p.pid);
            }
        }
        if chosen.len() == before {
            break;
        }
    }
    procs.iter().filter(|p| chosen.contains(&p.pid)).collect()
}

/// One measurement of a run's processes.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Sample {
    pub cpu_ms: u64,
    pub memory_bytes: u64,
    pub processes: u32,
}

impl Sample {
    /// Totals over `tree(procs, leader)`.
    pub fn of(procs: &[Proc], leader: u32, ticks_per_second: u64, page_bytes: u64) -> Sample {
        let chosen = tree(procs, leader);
        let ticks: u64 = chosen.iter().map(|p| p.cpu_ticks).sum();
        Sample {
            cpu_ms: ticks.saturating_mul(1000) / ticks_per_second.max(1),
            memory_bytes: chosen
                .iter()
                .map(|p| p.rss_pages.saturating_mul(page_bytes))
                .sum(),
            processes: chosen.len() as u32,
        }
    }
}

/// Usage a CLI reported about itself. Not verified by Spectra.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reported {
    /// Input tokens not read from or written to the prompt cache.
    pub input_tokens: u64,
    /// Input tokens read from or written to the prompt cache.
    pub cached_input_tokens: u64,
    pub output_tokens: u64,
    /// Claude Code's own cost estimate in US dollars; Codex reports none.
    pub cost_usd: Option<f64>,
}

/// The usage report in one line of CLI output, if it is one: Claude Code's
/// final `result` event, or a Codex `turn.completed` event.
pub fn reported(line: &str) -> Option<Reported> {
    if !line.contains("\"usage\"") {
        return None;
    }
    let v: serde_json::Value = serde_json::from_str(line).ok()?;
    let kind = v.get("type")?.as_str()?;
    if kind != "result" && kind != "turn.completed" {
        return None;
    }
    let usage = v.get("usage")?;
    let n = |k: &str| {
        usage
            .get(k)
            .and_then(serde_json::Value::as_u64)
            .unwrap_or(0)
    };
    // Claude Code's `input_tokens` excludes its cache tokens; Codex's
    // `input_tokens` already includes its `cached_input_tokens`.
    let cached = n("cached_input_tokens")
        + n("cache_read_input_tokens")
        + n("cache_creation_input_tokens");
    let input = if kind == "turn.completed" {
        n("input_tokens").saturating_sub(n("cached_input_tokens"))
    } else {
        n("input_tokens")
    };
    Some(Reported {
        input_tokens: input,
        cached_input_tokens: cached,
        output_tokens: n("output_tokens"),
        cost_usd: v
            .get("total_cost_usd")
            .and_then(serde_json::Value::as_f64)
            .filter(|c| c.is_finite() && *c >= 0.0),
    })
}

/// What is known about one run's resources so far.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Meter {
    /// Whether this platform measures processes at all.
    pub measured: bool,
    pub samples: u32,
    /// CPU time used, the highest seen (processes that exit unreaped drop out).
    pub cpu_ms: u64,
    pub memory_bytes: u64,
    pub peak_memory_bytes: u64,
    pub processes: u32,
    pub peak_processes: u32,
    pub stdout_bytes: u64,
    pub reported: Option<Reported>,
}

impl Meter {
    pub fn record(&mut self, s: Sample) {
        self.samples += 1;
        self.cpu_ms = self.cpu_ms.max(s.cpu_ms);
        self.memory_bytes = s.memory_bytes;
        self.peak_memory_bytes = self.peak_memory_bytes.max(s.memory_bytes);
        self.processes = s.processes;
        self.peak_processes = self.peak_processes.max(s.processes);
    }
    /// Codex reports each turn; one run can have several, so they add up.
    pub fn add_reported(&mut self, r: Reported) {
        let t = self.reported.get_or_insert_with(Reported::default);
        t.input_tokens += r.input_tokens;
        t.cached_input_tokens += r.cached_input_tokens;
        t.output_tokens += r.output_tokens;
        t.cost_usd = match (t.cost_usd, r.cost_usd) {
            (Some(a), Some(b)) => Some(a + b),
            (a, b) => a.or(b),
        };
    }
    /// Whether the run is over a memory ceiling (0 is off).
    pub fn over(&self, ceiling_mib: u64) -> bool {
        ceiling_mib > 0 && self.memory_bytes > ceiling_mib * 1024 * 1024
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(pid: u32, ppid: u32, pgrp: u32, ticks: u64, rss: u64) -> Proc {
        Proc {
            pid,
            ppid,
            pgrp,
            cpu_ticks: ticks,
            rss_pages: rss,
        }
    }

    #[test]
    fn parses_stat_lines_with_awkward_names() {
        let line = "4242 (node (claude) x) S 4200 4242 4242 0 -1 4194304 100 0 0 0 \
                    150 50 7 3 20 0 11 0 9000 123456789 2048 18446744073709551615";
        assert_eq!(parse_stat(line), Some(p(4242, 4200, 4242, 210, 2048)));
        assert_eq!(parse_stat("garbage"), None);
        assert_eq!(parse_stat("12 (x) S 1"), None);
    }

    #[test]
    fn a_run_is_its_group_and_every_descendant() {
        let procs = [
            p(100, 1, 100, 10, 1),   // the leader
            p(101, 100, 100, 10, 1), // in its group
            p(102, 101, 102, 10, 1), // new session (sandbox), child of 101
            p(103, 102, 102, 10, 1), // below it
            p(200, 1, 200, 10, 1),   // unrelated
            p(201, 200, 100, 10, 1), // joined the group by id: counted
        ];
        let mut ids: Vec<u32> = tree(&procs, 100).iter().map(|p| p.pid).collect();
        ids.sort();
        assert_eq!(ids, [100, 101, 102, 103, 201]);
        assert!(tree(&procs, 999).is_empty());
        let s = Sample::of(&procs, 100, 100, 4096);
        assert_eq!(
            s,
            Sample {
                cpu_ms: 500,
                memory_bytes: 5 * 4096,
                processes: 5
            }
        );
    }

    #[test]
    fn reads_both_clis_usage_reports() {
        let claude = r#"{"type":"result","subtype":"success","total_cost_usd":0.0123,"usage":{"input_tokens":12,"cache_creation_input_tokens":100,"cache_read_input_tokens":900,"output_tokens":34}}"#;
        assert_eq!(
            reported(claude),
            Some(Reported {
                input_tokens: 12,
                cached_input_tokens: 1000,
                output_tokens: 34,
                cost_usd: Some(0.0123)
            })
        );
        let codex = r#"{"type":"turn.completed","usage":{"input_tokens":5,"cached_input_tokens":2,"output_tokens":7}}"#;
        assert_eq!(reported(codex).unwrap().cost_usd, None);
        // Codex counts its cached tokens inside input_tokens: not twice here.
        let c = reported(codex).unwrap();
        assert_eq!((c.input_tokens, c.cached_input_tokens), (3, 2));
        assert_eq!(reported(r#"{"type":"assistant","usage":{}}"#), None);
        assert_eq!(
            reported(r#"{"type":"result","total_cost_usd":-1,"usage":{}}"#)
                .unwrap()
                .cost_usd,
            None
        );
        assert_eq!(reported("not json \"usage\""), None);

        let mut m = Meter::default();
        m.add_reported(reported(codex).unwrap());
        m.add_reported(reported(codex).unwrap());
        assert_eq!(m.reported.unwrap().output_tokens, 14);
        m.add_reported(reported(claude).unwrap());
        assert_eq!(m.reported.unwrap().cost_usd, Some(0.0123));
    }

    #[test]
    fn peaks_hold_and_the_ceiling_compares_current_memory() {
        let mut m = Meter::default();
        m.record(Sample {
            cpu_ms: 900,
            memory_bytes: 3 << 30,
            processes: 4,
        });
        m.record(Sample {
            cpu_ms: 400,
            memory_bytes: 1 << 30,
            processes: 2,
        });
        assert_eq!(
            (m.cpu_ms, m.peak_memory_bytes, m.peak_processes),
            (900, 3 << 30, 4)
        );
        assert_eq!((m.memory_bytes, m.processes, m.samples), (1 << 30, 2, 2));
        assert!(!m.over(0));
        assert!(!m.over(1024));
        assert!(m.over(512));
    }
}
