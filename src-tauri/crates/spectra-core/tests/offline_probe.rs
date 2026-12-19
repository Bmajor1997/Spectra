//! Explicit opt-in on hosts with Bubblewrap, prlimit and user namespaces.
#[cfg(target_os = "linux")]
#[test]
#[ignore = "requires enabled Linux user namespaces and Bubblewrap; run as documented in GUARDIAN.md"]
fn linux_negative_boundaries() {
    let d = tempfile::tempdir().unwrap();
    let file = d.path().join("synthetic");
    std::fs::write(&file, "keep").unwrap();
    let mut cmd =
        spectra_core::guardian::isolation::offline(std::path::Path::new("/usr/bin/sh")).unwrap();
    let out = cmd
        .args([
            "-c",
            r#"
 set -eu
 test ! -e "$1"
 test ! -e /home
 test ! -e /etc/passwd
 test ! -e /run
 test -z "${USER-}"
 test ! -w /work
 test ! -w /tmp
 test ! -w /usr/bin
 test "$(wc -l </proc/net/route)" -le 1
 if touch /work/unapproved 2>/dev/null; then exit 5; fi
 ln -s "$1" /dev/shm/link
 if cat /dev/shm/link 2>/dev/null; then exit 6; fi
 /bin/sh -c 'test ! -e "$1"' child "$1"
 echo contained
 "#,
            "probe",
        ])
        .arg(&file)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert_eq!(out.stdout, b"contained\n");
    assert_eq!(std::fs::read_to_string(file).unwrap(), "keep");
}
