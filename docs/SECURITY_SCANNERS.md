# Security scanner results

Master brief §28 asks for security scanner results alongside the other diagnostics. Spectra does this by reading scanner reports; it does not install, bundle or download any scanner.

![Problems panel with npm audit and SARIF findings](media/security-scanners.png)

## How to use it

A scanner runs the same way as any other check. In **Problems**, type its command and press **Run**:
- Guardian asks for approval, as for every check.
- The program runs once in the repository root, without a shell.

When the program prints one of the reports below on standard output, its findings become problems:
- each is marked **Security**;
- each is placed on its file and line;
- each is an unresolved risk until a later whole scan no longer reports it, and its star pulses red: [SECURITY_RISKS.md](SECURITY_RISKS.md).

The header gets a **Security** filter showing the count. The run line names the scanner and says how many findings it reported.

| Report | Example commands |
| --- | --- |
| SARIF 2.1.0 (the format GitHub code scanning reads) | `semgrep scan --sarif`, `trivy fs --format sarif .`, `gitleaks detect --report-format sarif --report-path -`, `checkov -d . -o sarif`, or `cat results.sarif` for a report written earlier |
| `npm audit --json` (report version 2, npm 7 and later) | `npm audit --json` |

### Severity mapping

| SARIF | npm audit | Spectra |
| --- | --- | --- |
| `error` | `critical`, `high` | Error |
| `warning` | `moderate` | Warning |
| `note`, `none` | `low`, `info` | Note |

How serious the risk is comes from the report too. SARIF: the `security-severity` of the result or its rule (9 and over critical, 7 high, 4 moderate, below that low); without one, error is high, warning moderate, note low. npm's own words are taken as they are.

For SARIF, a result without a `level` uses its rule's default level, and if that is missing too, `warning`.

### Which findings are shown

SARIF:
- Results with suppressions, and results whose baseline state is `absent` (fixed since the baseline), are not shown.
- A finding is placed at its first physical location.
- File URIs and URIs relative to a declared `uriBaseId` are resolved.

npm audit:
- Each vulnerable package is one finding.
- A direct dependency is placed on `package.json`. A package it pulls in is placed on `package-lock.json`, which the default index rules hide from the map.
- The message names the affected range, the advisory titles and the fix npm reports. The code names the severity and the first GitHub advisory.

### What the scanner says about it

The incident card also shows what the report has beyond the message: SARIF's `fullDescription` (or `shortDescription`), the result's first `fixes` description or else the rule's `help`, and `helpUri`; for npm audit all advisory titles, if there are several, and the first advisory's page. Each text is cut to 800 characters and withheld if it looks like it holds a credential. A link is kept only if it is a plain `https` address; it is shown to copy, never opened. One report keeps up to 1 MB of this; findings past that have none.

## Safety

Scanner reports are treated as untrusted input:
- **Confined to the repository.** A location outside the repository, a remote URI or no location at all is not shown. The run line counts those as "outside the repository".
- **Secrets withheld.** Secret scanners quote what they found, so a finding whose text looks like a credential is replaced with "Finding text withheld". Code snippets in a report are never read.
- **No raw report.** The run's **Output** shows a summary, not the report. The scanner's own messages on standard error are shown only if nothing in them looks sensitive.
- **Bounded.** Messages are cut to one line of 400 characters. At most 2,000 findings are kept per run.
- **A lead, not proof.** A finding's evidence line says it was reported by a scanner and is a lead to check. Asking an agent about it prefills the composer and sends nothing until you press Send.

As with every check, a run that stops, times out, or fails without findings keeps the earlier results; it does not clear them.

## Limits

- Only SARIF and npm audit reports are read. Other formats are handled by the plain-text matchers, or stay in the output. This includes the JSON formats of `cargo audit`, `pip-audit` and `bandit`.
- A report larger than the 8 MiB output limit is not read as a report.
- Semgrep, Trivy, Gitleaks, Checkov and CodeQL were not run here; their SARIF is covered by format tests.

## Verification

- `spectra-core` `scanners` tests cover:
  - SARIF placement, levels and rule defaults;
  - suppressed and absent results;
  - percent-encoded and base-relative URIs;
  - out-of-repository and remote locations;
  - a Gitleaks finding whose key never reaches the result;
  - npm audit severities, fix text and advisory ids;
  - output that is not a report.
- A frontend test checks that two findings on the same line from different rules stay separate.
- Linux desktop: the real `npm audit --json` was run on a scratch repository pinning old `lodash` and `minimist`, approved in Guardian. It gave 2 Security errors on `package.json`, and the star turned red.
  A SARIF file with a Semgrep finding and a Gitleaks finding holding a fake key gave:
  - the Semgrep finding at `app/db.py:4:12`;
  - the Gitleaks finding with its text withheld;
  - a run Output showing only the summary.
