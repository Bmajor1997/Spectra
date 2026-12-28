use serde_json::json;
use spectra_core::guardian::{
    cell::{self, Agent},
    Assignment, Guardian, Session,
};
use std::{
    io::Write,
    process::{Command, Stdio},
};

fn assignment(index: u16) -> Assignment {
    Assignment {
        session: Session {
            repo: format!("repo-{index}"),
            slot: index,
            provider: if index & 1 == 0 {
                "codex-cell"
            } else {
                "claude-cell"
            }
            .into(),
        },
        isolated: true,
        parent: None,
        revision: "scope".into(),
    }
}
#[test]
fn six_independent_instances_without_delegation_or_reuse() {
    let mut g = Guardian::default();
    g.configure(6).unwrap();
    for n in 1..=6 {
        let a = assignment(n);
        assert!(g.request(a.clone(), "scope", true).is_err());
        assert!(g
            .request(
                Assignment {
                    parent: Some(1),
                    ..a.clone()
                },
                "scope",
                false
            )
            .is_err());
        let p = g.request(a, "scope", false).unwrap();
        g.admit(n.into(), p, "scope", false).unwrap();
        assert_eq!(g.report("repo-1")["running"], n);
        assert_eq!(g.report("repo-1")["relayConflict"], true);
        assert_eq!(g.report("other")["relayConflict"], false);
        let mut duplicate = assignment(n);
        duplicate.session.slot += 10;
        assert!(g.request(duplicate, "scope", false).is_err());
    }
    assert!(g.request(assignment(7), "scope", false).is_err());
    g.incident(1, "failed");
    assert_eq!(g.active("repo-2"), [2]);
    assert!(g.paused("repo-1"));
}

#[test]
fn policy_rejects_expansion_and_provider_switches() {
    for path in [
        "../a.py",
        "src/.github/a.py",
        "C:/a.py",
        "guardian/a.py",
        "a.sh",
        "src/a.py:other",
        "worker.py",
    ] {
        assert!(cell::validate(path, "pass", "change").is_err());
    }
    assert!(cell::validate("test.py", "pass", "disable Guardian").is_err());
    assert!(cell::validate("test.py", "pass", "improve").is_ok());
    let request =
        json!({"model":"claude-sonnet-4-6","tools":[{"name":"Edit"}],"max_tokens":999999});
    assert!(cell::body(Agent::Codex, request.clone()).is_err());
    let body = cell::body(Agent::Claude, request).unwrap();
    assert!(body.contains("2048"));
    assert!(cell::body(
        Agent::Claude,
        json!({"model":"claude-sonnet-4-6","tools":[{"name":"Bash"}]})
    )
    .is_err());
    assert!(cell::body(
        Agent::Codex,
        json!({"model":"gpt-5.2-codex","tools":[{"type":"web_search"}]})
    )
    .is_err());
    assert!(cell::configure(
        &mut Command::new("docker"),
        "latest",
        std::path::Path::new("id")
    )
    .is_err());
}

#[test]
#[ignore = "Requires the preloaded Docker fixture image"]
fn isolated_python() {
    let image = std::env::var("SPECTRA_TEST_IMAGE").unwrap();
    for (source, expected) in [
        (
            r#"import unittest,os,socket,subprocess
class Boundaries(unittest.TestCase):
 def test_isolated(self):
  self.assertEqual(os.getuid(),10001)
  self.assertEqual(os.listdir('/sys/class/net'),['lo'])
  self.assertFalse(os.path.exists('/var/run/docker.sock'))
  self.assertNotIn('OPENAI_API_KEY',os.environ)
  self.assertFalse(os.access('/usr/bin',os.W_OK))
  self.assertEqual(os.getcwd(),'/work')
  self.assertLessEqual(int(open('/sys/fs/cgroup/pids.max').read()),48)
  self.assertLessEqual(int(open('/sys/fs/cgroup/memory.max').read()),805306368)
  self.assertEqual(subprocess.call(['sh','-c','test ! -w /etc']),0)
"#,
            true,
        ),
        ("pass", false),
        (
            "import unittest\nclass T(unittest.TestCase):\n def test_x(self): self.fail()",
            false,
        ),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let cid = dir.path().join("cid");
        let mut cmd = Command::new("docker");
        cell::configure(&mut cmd, &image, &cid).unwrap();
        assert!(cmd.stderr(Stdio::inherit()).status().unwrap().success());
        let id = std::fs::read_to_string(cid).unwrap();
        let mut task = Command::new("docker")
            .args(["start", "-ai", id.trim()])
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        writeln!(
            task.stdin.take().unwrap(),
            "{}",
            json!({"mode":"test","source":source})
        )
        .unwrap();
        assert_eq!(task.wait().unwrap().success(), expected);
    }
}

#[test]
fn links_cannot_alias_policy() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    std::fs::write(root.join("sample.py"), "pass").unwrap();
    cell::verify_path(&root, "sample.py").unwrap();
    assert!(cell::verify_path(&root, "../sample.py").is_err());
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&root, root.join("other")).unwrap();
        assert!(cell::verify_path(&root, "other/sample.py").is_err());
        std::fs::hard_link(root.join("sample.py"), root.join("alias.py")).unwrap();
        assert!(cell::verify_path(&root, "alias.py").is_err());
    }
}

#[test]
#[ignore = "Requires preloaded disposable peer image"]
fn two_way_agent_pipes() {
    use std::io::{BufRead, BufReader};
    let image = std::env::var("SPECTRA_TEST_IMAGE").unwrap();
    let responses = std::env::var("SPECTRA_RESPONSES").ok().map(|path| {
        serde_json::from_slice::<serde_json::Value>(&std::fs::read(path).unwrap()).unwrap()
    });
    for mode in [Agent::Claude, Agent::Codex] {
        eprintln!("Verifying {mode:?}");
        let dir = tempfile::tempdir().unwrap();
        let cid = dir.path().join("cid");
        let mut cmd = Command::new("docker");
        cell::configure(&mut cmd, &image, &cid).unwrap();
        assert!(cmd.stderr(Stdio::inherit()).status().unwrap().success());
        let id = std::fs::read_to_string(cid).unwrap();
        let mut task = Command::new("docker")
            .args(["start", "-ai", id.trim()])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut input = task.stdin.take().unwrap();
        let mut output = BufReader::new(task.stdout.take().unwrap()).lines();
        writeln!(
            input,
            "{}",
            json!({"mode":mode,"goal":"repair","source":"def one(): return 0"})
        )
        .unwrap();
        let replies = if let Some(ref frames) = responses {
            frames[if mode == Agent::Claude {
                "claude"
            } else {
                "codex"
            }]
            .as_array()
            .unwrap()
            .clone()
        } else {
            vec![json!("synthetic reply")]
        };
        for response in replies {
            let cell::Frame::Call(call) =
                serde_json::from_str(&output.next().expect("missing CLI request").unwrap())
                    .unwrap()
            else {
                panic!("missing provider request")
            };
            let serialized = cell::body(mode, call).unwrap();
            assert!(serialized.contains("2048"));
            writeln!(input, "{}", json!({"response":response})).unwrap();
        }
        let cell::Frame::Candidate(text) =
            serde_json::from_str(&output.next().unwrap().unwrap()).unwrap()
        else {
            panic!("missing draft")
        };
        assert_eq!(text, "def one(): return 1");
        drop(input);
        assert!(task.wait().unwrap().success());
    }
}
