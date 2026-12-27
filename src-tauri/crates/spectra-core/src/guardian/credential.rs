//! Finds text shaped like a real credential, for Guardian's run checks.
//!
//! A match stops every agent in the worktree, so ordinary words about sign-in
//! ("Token refresh: sessions now renew early") must not match. What matches is
//! a value: a known key format, a private key block, a password or token with a
//! literal value, a login in a URL. The wider word filter,
//! [`super::sensitive`], stays in use for text that is only saved, shown or
//! sent to a cloud reviewer, where withholding too much stops nothing.

const DOTS: &str = "••••";

/// Provider key formats: the prefix, and how much must follow it.
const PREFIXES: [(&str, usize); 12] = [
    ("github_pat_", 8),
    ("ghp_", 8),
    ("gho_", 8),
    ("ghs_", 8),
    ("ghu_", 8),
    ("ghr_", 8),
    ("sk-ant-", 8),
    ("sk-proj-", 8),
    ("xoxb-", 8),
    ("xoxp-", 8),
    ("AKIA", 16),
    ("ASIA", 16),
];

const KEYS: [&str; 6] = [
    "password", "token", "secret", "api_key", "apikey", "api-key",
];

/// Values that name a kind of credential, or stand in for one.
const ORDINARY: [&str; 26] = [
    "true",
    "false",
    "null",
    "none",
    "undefined",
    "string",
    "text",
    "required",
    "optional",
    "bearer",
    "basic",
    "oauth",
    "bcrypt",
    "argon",
    "scrypt",
    "pbkdf",
    "sha",
    "hmac",
    "base",
    "example",
    "changeme",
    "placeholder",
    "redacted",
    "hidden",
    "masked",
    "await",
];

/// Words that tools put in brackets where a value was taken out.
const MASKS: [&str; 6] = [
    "redacted", "removed", "hidden", "masked", "filtered", "omitted",
];

/// `[REDACTED]`, `[redacted-token]`: only a mask word, and plain words after it,
/// inside one pair of brackets. Unquoted, the value was cut at the closing one.
fn bracketed_mask(value: &str) -> bool {
    let Some(inner) = value.strip_prefix('[') else {
        return false;
    };
    let inner = inner.strip_suffix(']').unwrap_or(inner);
    let mut words = inner.split(['_', '-', ':']);
    words
        .next()
        .is_some_and(|w| MASKS.iter().any(|m| w.eq_ignore_ascii_case(m)))
        && words.all(|w| w.chars().all(|c| c.is_ascii_alphabetic()))
}

fn token_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/' | '+' | '=' | '~')
}

/// The leading run of characters a key can hold, without closing punctuation.
fn token(text: &str) -> &str {
    let end = text.find(|c| !token_char(c)).unwrap_or(text.len());
    let run = text[..end].trim_end_matches(['.', '/']);
    // `=` only pads the end of a key; `token_ttl=900` is a name and a value.
    match run.find('=') {
        Some(at) if run[at..].contains(|c| c != '=') => &run[..at],
        _ => run,
    }
}

/// `xxxxxxxx`, `...` and `----` stand in for a value and are not one.
fn varied(value: &str) -> bool {
    let mut seen: Vec<char> = value.chars().filter(char::is_ascii_alphanumeric).collect();
    seen.sort_unstable();
    seen.dedup();
    seen.len() >= 3
}

fn digits_and_letters(value: &str) -> bool {
    value.contains(|c: char| c.is_ascii_digit())
        && value.contains(|c: char| c.is_ascii_alphabetic())
}

/// A whole reference, call or mask: `$TOKEN`, `${TOKEN}`, `<token>`, `%TOKEN%`,
/// `%s`, `load(…`, `keys[0`, `ab***`. The same characters inside a password
/// (`Tricky%492Pass`) are part of its value.
fn refers_or_masks(value: &str, quoted: bool) -> bool {
    let path = |s: &str| {
        !s.is_empty()
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | ':'))
    };
    if value.contains("${") || value.contains("{{") || value.contains("***") {
        return true;
    }
    // `token => …` is a function, and no password is written with these marks.
    if value.starts_with('>') || value.contains(['…', '•']) {
        return true;
    }
    if bracketed_mask(value) {
        return true;
    }
    if let Some(rest) = value.strip_prefix('%') {
        return rest.len() == 1 || rest.strip_suffix('%').is_some_and(path);
    }
    // No variable's name starts with a digit, apart from `$1`: this is a password that starts with `$`.
    if value.strip_prefix('$').is_some_and(|rest| {
        rest.starts_with(|c: char| c.is_ascii_digit())
            && rest.contains(|c: char| !c.is_ascii_digit())
    }) {
        return false;
    }
    let opened = value.trim_start_matches(['$', '{', '<', '(']);
    if opened.len() < value.len() && path(opened.trim_end_matches(['}', '>', ')', '['])) {
        return true;
    }
    // In quotes a bracket is only a character.
    !quoted
        && opened.find(['(', '[', '<']).is_some_and(|at| {
            path(&opened[..at]) && !opened[..at].contains(|c: char| c.is_ascii_digit())
        })
}

/// A name or a placeholder rather than a literal: `settings.token`, `$TOKEN`,
/// `<token>`, `getToken()`, `password`, `sha256`.
fn stands_for_a_value(value: &str, quoted: bool) -> bool {
    let lower = value.to_ascii_lowercase();
    let name = |part: &str| {
        part.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_')
            && part.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
    };
    // `new_password` and `API2_TOKEN` are names. One word with a digit in it (`Sup3rsecret`) is a password.
    let one_word_with_digit =
        value.chars().all(|c| c.is_ascii_alphanumeric()) && digits_and_letters(value);
    refers_or_masks(value, quoted)
        || (!one_word_with_digit
            && KEYS
                .iter()
                .any(|k| lower.trim_end_matches('s').ends_with(k)))
        || (value.contains('.') && value.split('.').all(name))
        || ORDINARY
            .iter()
            .any(|w| lower.strip_prefix(w).is_some_and(|rest| rest.len() <= 3))
}

/// The start of a word: "disk-" and "task-" hold no key.
fn starts_word(text: &str, at: usize) -> bool {
    !text[..at]
        .chars()
        .next_back()
        .is_some_and(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

fn known_format(text: &str) -> Option<String> {
    for (prefix, least) in PREFIXES {
        for (at, _) in text.match_indices(prefix) {
            let value = token(&text[at + prefix.len()..]);
            let upper = prefix.starts_with('A');
            if value.len() >= least
                && varied(value)
                && (!upper
                    || (starts_word(text, at)
                        && value
                            .chars()
                            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())))
            {
                return Some(format!("{prefix}{DOTS}"));
            }
        }
    }
    for (at, _) in text.match_indices("sk-") {
        let value = token(&text[at + 3..]);
        if starts_word(text, at) && value.len() >= 12 && digits_and_letters(value) {
            return Some(format!("sk-{DOTS}"));
        }
    }
    None
}

fn private_key(text: &str) -> Option<String> {
    text.to_ascii_lowercase()
        .lines()
        .any(|line| {
            line.split_once("begin ")
                .is_some_and(|(before, _)| before.ends_with("--") || before.ends_with("-- "))
                && line.contains("private key")
        })
        .then(|| "a private key block".to_owned())
}

fn authorization(text: &str, lower: &str) -> Option<String> {
    let scheme = |at: usize, least: usize| {
        let rest = text[at..].trim_start_matches([' ', '\t', '"', '\'', '\\']);
        let value = token(rest);
        value.len() >= least && varied(value) && !stands_for_a_value(value, false) && {
            // Prose has words here ("Bearer authentication"); a key has digits,
            // base64 padding or capitals inside it.
            digits_and_letters(value)
                || value.ends_with('=')
                || value.chars().skip(1).any(|c| c.is_ascii_uppercase())
                    && value.contains(|c: char| c.is_ascii_lowercase())
        }
    };
    for (at, word) in lower.match_indices("authorization") {
        let after = &lower[at + word.len()..];
        let rest = after.trim_start_matches(['"', '\'', '\\', ' ']);
        let Some(rest) = rest.strip_prefix([':', '=']) else {
            continue;
        };
        let rest = rest.trim_start_matches([' ', '"', '\'', '\\']);
        let rest = ["bearer ", "basic ", "token "]
            .iter()
            .find_map(|s| rest.strip_prefix(s))
            .unwrap_or(rest);
        if scheme(lower.len() - rest.len(), 6) {
            return Some(format!("Authorization: {DOTS}"));
        }
    }
    lower
        .match_indices("bearer ")
        .any(|(at, word)| scheme(at + word.len(), 12))
        .then(|| format!("Bearer {DOTS}"))
}

/// Past a Markdown `*` or `**`. Three or more stand in for a hidden value.
fn past_emphasis(text: &str) -> &str {
    let rest = text.trim_start_matches('*');
    if text.len() - rest.len() <= 2 {
        rest
    } else {
        text
    }
}

/// `password=hunter2`, `DB_PASSWORD="…"`, `{"access_token": "…"}`, `**Password:** …`.
fn assignment(text: &str, lower: &str) -> Option<String> {
    for key in KEYS {
        for (at, _) in lower.match_indices(key) {
            let mut rest = &text[at + key.len()..];
            // `secret_key`, `token_value`; `token_type` and `token_ttl` hold no secret.
            for part in ["_access_key", "_key", "-key", "_value", "-value"] {
                // Names come in any case: AWS_SECRET_ACCESS_KEY.
                if lower[at + key.len()..].starts_with(part) {
                    rest = &rest[part.len()..];
                    break;
                }
            }
            let named = rest;
            let rest = rest.trim_start_matches(['"', '\'', '`', '*', '\\', ' ', '\t']);
            let tight = named.starts_with('=');
            let equals = rest.starts_with('=');
            let Some(rest) = rest.strip_prefix(['=', ':']) else {
                continue;
            };
            let line = rest.lines().next().unwrap_or_default();
            let spaced = line.starts_with([' ', '\t']);
            let line = line.trim_start().trim_start_matches('\\');
            // `**Password:** x` closes the name's emphasis here; `password: **x**` opens the value's.
            let after = past_emphasis(line);
            let line = if after.starts_with([' ', '\t']) {
                after.trim_start()
            } else {
                line
            };
            let plain = past_emphasis(line);
            let emphasized = plain.len() < line.len();
            let quoted = plain.starts_with(['"', '\'', '`']);
            let line = plain.trim_start_matches(['"', '\'', '`']);
            let end = line
                .find(|c: char| {
                    c.is_whitespace()
                        || matches!(c, '"' | '\'' | '`' | '\\')
                        || (!quoted && matches!(c, ',' | ';' | '&' | ')' | '}' | ']' | '|'))
                })
                .unwrap_or(line.len());
            let (value, left) = line.split_at(end);
            let value = if emphasized {
                value.trim_end_matches('*')
            } else {
                value
            };
            if !varied(value) || stands_for_a_value(value, quoted) {
                continue;
            }
            let ends_line = left
                .trim_matches(|c: char| c.is_whitespace() || c.is_ascii_punctuation())
                .is_empty();
            let shaped = if tight && !spaced {
                // `max_token=4096` is a limit, `password=482913` is a password.
                key != "token" || value.contains(|c: char| !c.is_ascii_digit())
            } else {
                // In prose and code a colon or a spaced `=` is followed by words
                // or names, so the value itself has to look like a secret.
                (digits_and_letters(value)
                    && (value.len() >= 20 || (value.len() >= 7 && (quoted || emphasized || ends_line))))
                    // `password = synthetic` on its own. A name in code usually has
                    // more after it: `response.token`, `next_token`, `;`.
                    || (equals && ends_line && !left.starts_with(';')
                        && value.len() >= 6
                        && value.chars().all(|c| c.is_ascii_alphanumeric()))
            };
            if shaped {
                return Some(format!("{key}={DOTS}"));
            }
        }
    }
    None
}

/// `https://name:password@host`. `ssh://git@host` names a user and no secret.
fn url_login(text: &str) -> Option<String> {
    text.split("://").skip(1).find_map(|rest| {
        let end = rest
            .find(|c: char| {
                c == '/' || c.is_whitespace() || matches!(c, '"' | '\'' | '`' | '<' | '>')
            })
            .unwrap_or(rest.len());
        let (login, _) = rest[..end].rsplit_once('@')?;
        let secret = login.split_once(':').map_or(login, |(_, secret)| secret);
        let found = if login.contains(':') {
            !secret.is_empty() && !stands_for_a_value(secret, true)
        } else {
            login.len() >= 20 && digits_and_letters(login)
        };
        found.then(|| format!("a login in a web address (://{DOTS}@)"))
    })
}

/// What looks like a credential in `text`, with its value masked, or `None`.
/// The result never holds any part of the value.
pub fn credential(text: &str) -> Option<String> {
    // ASCII lowercasing keeps every byte offset.
    let lower = text.to_ascii_lowercase();
    private_key(text)
        .or_else(|| known_format(text))
        .or_else(|| authorization(text, &lower))
        .or_else(|| assignment(text, &lower))
        .or_else(|| url_login(text))
}

fn pictograph(c: char) -> bool {
    matches!(c, '\u{2190}'..='\u{2bff}' | '\u{1f000}'..='\u{1faff}')
}

/// Characters that can reorder or hide what a person reads. The joiner inside
/// an emoji such as 👨‍💻 hides nothing.
pub fn hidden_controls(text: &str) -> bool {
    let chars: Vec<char> = text.chars().collect();
    chars.iter().enumerate().any(|(i, &c)| {
        if c == '\u{200d}' {
            let before = chars[..i]
                .iter()
                .rev()
                .find(|c| !matches!(c, '\u{fe0f}' | '\u{1f3fb}'..='\u{1f3ff}'));
            return !(before.is_some_and(|c| pictograph(*c))
                && chars.get(i + 1).is_some_and(|c| pictograph(*c)));
        }
        matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{200b}'..='\u{200f}')
            || (c.is_control() && !matches!(c, '\n' | '\t' | '\r'))
    })
}

/// Why Guardian stops a run or refuses a prompt with this text, in words that
/// can be shown, or `None`.
pub fn unsafe_text(text: &str) -> Option<String> {
    credential(text)
        .map(|found| format!("what looks like a credential ({found})"))
        .or_else(|| hidden_controls(text).then(|| "hidden control characters".to_owned()))
}

#[cfg(test)]
mod tests {
    use super::{credential, unsafe_text};

    /// Built at run time, so no scanner takes the source for a leak.
    fn join(parts: &[&str]) -> String {
        parts.concat()
    }

    #[test]
    fn ordinary_words_about_sign_in_are_not_credentials() {
        for text in [
            "- **Token refresh**: sessions now renew five minutes before they expire.",
            "Fix token refresh: users are logged out after an hour",
            "Password field: masked by default",
            "Password: at least 12 characters",
            "- token: 2-minute lifetime, then renewed",
            "secret: sha256 of the body",
            "password: argon2id",
            "Send the Authorization: header with each call",
            "Authorization: Bearer <token>",
            "curl -H \"Authorization: Bearer $TOKEN\" https://api.example.invalid",
            "Use Bearer authentication for the API",
            "const maxTokens = 4096;",
            "max_token=4096 token_type=bearer token_ttl=900",
            "const token = await getToken();",
            "password = hashed;",
            "token = response.json()['access']",
            "token = next_page",
            "login(user, password=password, token=settings.token)",
            "interface Session { token: string; apiKey: string }",
            "api_key = process.env.API_KEY",
            "PASSWORD=changeme TOKEN=xxxxxxxx SECRET=${SECRET}",
            "| token | type |",
            "The sk-learn model is trained; see task-runner-2024-notes",
            "Slovakian translations: Akia",
            "ghp_ is the prefix of a GitHub token, as in ghp_xxxxxxxxxxxx",
            "Rotate the private key: see the runbook",
            "git clone ssh://git@github.com/owner/repo and mail me@example.invalid",
            "postgres://user:password@localhost/db",
            "postgres://user:$DB_PASS@localhost/db and ://%s:%s@host",
            "password=\"${DB_PASSWORD}\" token=\"<your-token-1>\" secret='{{ vault1 }}'",
            "password=%DB_PASSWORD1% password=\"%s\" secret=$(cat secret1)",
            "token=load_token(path1) secret=keys[0] password=ab12***",
            "password=\"[REDACTED]\" token=[REDACTED] secret='[redacted-token]'",
            "{\"api_key\": \"[Filtered]\"} https://name:[REDACTED]@example.invalid",
            "tokens.map(token=>token.value1)",
            "AWS_SECRET_ACCESS_KEY=$AWS_SECRET_ACCESS_KEY",
            "**Password**: at least 12 characters, **Token:** `string`, `password`: **required**",
            "**Password:** `$DB_PASS` and password: **your_password** and `token`: `<token>`",
            "password=****1234 password: `***` **Password:** ****",
            "password=$1 token=API2_TOKEN secret=new_password password=newPassword",
            "All finished \u{1F468}\u{200D}\u{1F4BB} \u{1F3F3}\u{FE0F}\u{200D}\u{1F308}",
        ] {
            assert_eq!(unsafe_text(text), None, "{text}");
        }
    }

    #[test]
    fn real_formats_are_found_and_their_value_is_never_shown() {
        let tail = "9fK2mQ7xLw4R8tZp1VbN";
        for text in [
            join(&["gh", "p_", tail]),
            join(&["pushed with github", "_pat_", tail, "."]),
            join(&["sk-", "ant-api03-", tail]),
            join(&["key sk-", "live-", tail]),
            join(&["AK", "IA", "IOSFODNN7QWERTYU"]),
            join(&["xo", "xb-", tail]),
            join(&["Authorization: Bearer ", tail]),
            join(&["authorization: ", "abc123xyz"]),
            join(&["curl -H 'Authorization: Basic ", "bmFtZTpzYW1wbGU=", "'"]),
            join(&["password", "=value"]),
            join(&["Check failed: deploy --password", "=hunter2"]),
            join(&["TOKEN", "=abc ./release"]),
            join(&["password: ", "hunter2"]),
            join(&["use password = ", "synthetic"]),
            join(&["AWS_SECRET_ACCESS_KEY", "=", tail]),
            join(&["DB_SECRET_KEY", ": \"", tail, "\""]),
            join(&["password", "=\"Tricky%492Pass\""]),
            join(&["password", "=Tri$ky*492<Pass"]),
            join(&["password", "=\"a,b(1){9}[x]\""]),
            join(&["password", "=\"[REDACTED]Tricky492\""]),
            join(&["password", "=\"[Tricky492]\""]),
            join(&["https://name:", "sam%40pl$e*9", "@example.invalid"]),
            join(&["password", "=\"Sup3r", "secret\""]),
            join(&["https://name:", "Hunter2", "password@example.invalid"]),
            join(&["password", "=$", "9fK2mQ7xLw"]),
            join(&["DB password", ": `Sup3r", "Pass9`"]),
            join(&["`password`", ": Sup3r", "Pass9"]),
            join(&["**Password:", "** Sup3r", "Pass9"]),
            join(&["**Password**: ", "**Sup3r", "Pass9** is set"]),
            join(&["**Token:** `", tail, "`"]),
            join(&["use token = ", "synthetic"]),
            join(&["{\"access_token\": \"", tail, "\"}"]),
            join(&["{\\\"client_secret\\\": \\\"", tail, "\\\"}"]),
            join(&["aws_secret_access_key = ", tail, tail]),
            join(&["https://name:", "sample", "@example.invalid"]),
            join(&["https://", tail, tail, "@example.invalid/x"]),
            join(&["-----BEGIN ", "OPENSSH PRIVATE KEY-----"]),
        ] {
            let found = credential(&text);
            assert!(found.is_some(), "{text}");
            for part in [tail, "hunter2", "value", "abc", "sample", "IOSF", "bmFt"] {
                assert!(
                    !found.as_deref().unwrap_or_default().contains(part),
                    "{found:?}"
                );
            }
        }
    }

    #[test]
    fn hidden_characters_are_still_refused() {
        for text in [
            "\u{202e}approve",
            "a\u{200b}b",
            "a\u{200d}b",
            "\u{1F468}\u{200D}",
            "\x1b[2J",
        ] {
            assert!(unsafe_text(text).is_some(), "{text:?}");
        }
    }
}
