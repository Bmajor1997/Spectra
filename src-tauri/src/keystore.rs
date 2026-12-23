//! The operating system's key store, for the audit journal's checkpoint
//! (`spectra_core::guardian::anchor`). One small text value per audit folder:
//!
//! - Windows: a generic credential in Credential Manager;
//! - macOS: a generic password in the login Keychain;
//! - Linux: an item in the Secret Service's default collection (GNOME
//!   Keyring, KWallet and others), over D-Bus.
//!
//! Only crates already in Spectra's dependency tree are used. The value is a
//! record count and a SHA-256 hash: integrity data, not a secret.

use spectra_core::guardian::anchor::KeyStore;
use std::path::Path;

const SERVICE: &str = "Spectra audit checkpoint";

/// The key store for the audit journal in `dir`, if this system has one.
pub fn for_audit(dir: &Path) -> Option<Box<dyn KeyStore>> {
    // A name per audit folder, so a development build and an installed one
    // (different data folders) keep separate checkpoints.
    let account = spectra_core::guardian::digest(dir.display().to_string())[..16].to_owned();
    os::open(account)
}

#[cfg(windows)]
mod os {
    use super::{KeyStore, SERVICE};
    use windows_sys::Win32::Foundation::{GetLastError, ERROR_NOT_FOUND};
    use windows_sys::Win32::Security::Credentials::{
        CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
    };

    pub struct CredentialManager {
        target: Vec<u16>,
    }

    pub fn open(account: String) -> Option<Box<dyn KeyStore>> {
        let target = format!("{SERVICE}/{account}")
            .encode_utf16()
            .chain(Some(0))
            .collect();
        Some(Box::new(CredentialManager { target }))
    }

    impl KeyStore for CredentialManager {
        fn name(&self) -> &'static str {
            "Windows Credential Manager"
        }

        fn get(&self) -> Result<Option<String>, String> {
            let mut found: *mut CREDENTIALW = std::ptr::null_mut();
            // SAFETY: `target` is NUL-terminated UTF-16; on success `found`
            // points to a credential this process must free with CredFree.
            unsafe {
                if CredReadW(self.target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut found) == 0 {
                    return match GetLastError() {
                        ERROR_NOT_FOUND => Ok(None),
                        code => Err(format!("Credential Manager error {code}")),
                    };
                }
                let c = &*found;
                let bytes = if c.CredentialBlob.is_null() {
                    Vec::new()
                } else {
                    std::slice::from_raw_parts(c.CredentialBlob, c.CredentialBlobSize as usize)
                        .to_vec()
                };
                CredFree(found as *const _);
                String::from_utf8(bytes)
                    .map(Some)
                    .map_err(|_| "The saved checkpoint is not text".into())
            }
        }

        fn set(&self, value: &str) -> Result<(), String> {
            let cred = CREDENTIALW {
                Type: CRED_TYPE_GENERIC,
                TargetName: self.target.as_ptr() as *mut u16,
                CredentialBlobSize: value.len() as u32,
                CredentialBlob: value.as_ptr() as *mut u8,
                Persist: CRED_PERSIST_LOCAL_MACHINE,
                ..Default::default()
            };
            // SAFETY: every pointer in `cred` outlives the call; Windows copies them.
            if unsafe { CredWriteW(&cred, 0) } == 0 {
                return Err(format!("Credential Manager error {}", unsafe {
                    GetLastError()
                }));
            }
            Ok(())
        }
    }
}

#[cfg(target_os = "macos")]
mod os {
    use super::{KeyStore, SERVICE};
    use security_framework::passwords::{get_generic_password, set_generic_password};

    /// The Keychain's "item not found".
    const NOT_FOUND: i32 = -25300;

    pub struct Keychain {
        account: String,
    }

    pub fn open(account: String) -> Option<Box<dyn KeyStore>> {
        Some(Box::new(Keychain { account }))
    }

    impl KeyStore for Keychain {
        fn name(&self) -> &'static str {
            "the macOS Keychain"
        }

        fn get(&self) -> Result<Option<String>, String> {
            match get_generic_password(SERVICE, &self.account) {
                Ok(bytes) => String::from_utf8(bytes)
                    .map(Some)
                    .map_err(|_| "The saved checkpoint is not text".into()),
                Err(e) if e.code() == NOT_FOUND => Ok(None),
                Err(e) => Err(format!("Keychain error {}", e.code())),
            }
        }

        fn set(&self, value: &str) -> Result<(), String> {
            set_generic_password(SERVICE, &self.account, value.as_bytes())
                .map_err(|e| format!("Keychain error {}", e.code()))
        }
    }
}

#[cfg(target_os = "linux")]
mod os {
    use super::{KeyStore, SERVICE};
    use gio::glib;
    use gio::prelude::*;
    use glib::variant::ObjectPath;
    use glib::{Variant, VariantTy};
    use std::collections::HashMap;

    const BUS: &str = "org.freedesktop.secrets";
    const ROOT: &str = "/org/freedesktop/secrets";
    const DEFAULT: &str = "/org/freedesktop/secrets/aliases/default";

    pub struct SecretService {
        /// A given connection (tests); otherwise the session bus.
        conn: Option<gio::DBusConnection>,
        attributes: HashMap<String, String>,
    }

    pub fn open(account: String) -> Option<Box<dyn KeyStore>> {
        Some(Box::new(SecretService::new(None, account)))
    }

    fn path(p: &str) -> Result<ObjectPath, String> {
        ObjectPath::try_from(p.to_owned()).map_err(|_| "Bad D-Bus path from the key store".into())
    }

    impl SecretService {
        pub fn new(conn: Option<gio::DBusConnection>, account: String) -> Self {
            let attributes = HashMap::from([
                ("application".to_owned(), "spectra".to_owned()),
                ("service".to_owned(), SERVICE.to_owned()),
                ("account".to_owned(), account),
            ]);
            Self { conn, attributes }
        }

        fn connection(&self) -> Result<gio::DBusConnection, String> {
            match &self.conn {
                Some(c) => Ok(c.clone()),
                None => gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE)
                    .map_err(|e| format!("No session bus: {}", e.message())),
            }
        }

        fn call(
            conn: &gio::DBusConnection,
            object: &str,
            interface: &str,
            method: &str,
            params: Variant,
            reply: &str,
        ) -> Result<Variant, String> {
            conn.call_sync(
                Some(BUS),
                object,
                &format!("org.freedesktop.Secret.{interface}"),
                method,
                Some(&params),
                VariantTy::new(reply).ok(),
                gio::DBusCallFlags::NONE,
                5000,
                gio::Cancellable::NONE,
            )
            .map_err(|e| format!("Secret Service: {}", e.message()))
        }

        /// A plain (unencrypted, local) session; closed by `f`'s caller.
        fn with_session<T>(
            &self,
            f: impl FnOnce(&gio::DBusConnection, &str) -> Result<T, String>,
        ) -> Result<T, String> {
            let conn = self.connection()?;
            let opened = Self::call(
                &conn,
                ROOT,
                "Service",
                "OpenSession",
                ("plain", "".to_variant()).to_variant(),
                "(vo)",
            )?;
            let session = opened
                .child_value(1)
                .str()
                .ok_or("No Secret Service session")?
                .to_owned();
            let out = f(&conn, &session);
            let _ = Self::call(&conn, &session, "Session", "Close", ().to_variant(), "()");
            out
        }
    }

    impl KeyStore for SecretService {
        fn name(&self) -> &'static str {
            "the Secret Service key store"
        }

        fn get(&self) -> Result<Option<String>, String> {
            self.with_session(|conn, session| {
                let found = Self::call(
                    conn,
                    ROOT,
                    "Service",
                    "SearchItems",
                    (self.attributes.clone(),).to_variant(),
                    "(aoao)",
                )?;
                let unlocked: Vec<String> = found
                    .child_value(0)
                    .iter()
                    .filter_map(|v| v.str().map(str::to_owned))
                    .collect();
                let Some(item) = unlocked.first() else {
                    return if found.child_value(1).n_children() > 0 {
                        Err("The key store is locked. Unlock it, then check again.".into())
                    } else {
                        Ok(None)
                    };
                };
                let secrets = Self::call(
                    conn,
                    ROOT,
                    "Service",
                    "GetSecrets",
                    (vec![path(item)?], path(session)?).to_variant(),
                    "(a{o(oayays)})",
                )?;
                let all = secrets.child_value(0);
                if all.n_children() == 0 {
                    return Ok(None);
                }
                let value = all
                    .child_value(0)
                    .child_value(1)
                    .child_value(2)
                    .get::<Vec<u8>>()
                    .ok_or("Unexpected reply from the key store")?;
                String::from_utf8(value)
                    .map(Some)
                    .map_err(|_| "The saved checkpoint is not text".into())
            })
        }

        fn set(&self, value: &str) -> Result<(), String> {
            self.with_session(|conn, session| {
                let properties: HashMap<String, Variant> = HashMap::from([
                    (
                        "org.freedesktop.Secret.Item.Label".to_owned(),
                        SERVICE.to_variant(),
                    ),
                    (
                        "org.freedesktop.Secret.Item.Attributes".to_owned(),
                        self.attributes.to_variant(),
                    ),
                ]);
                let secret = (
                    path(session)?,
                    Vec::<u8>::new(),
                    value.as_bytes().to_vec(),
                    "text/plain",
                );
                let made = Self::call(
                    conn,
                    DEFAULT,
                    "Collection",
                    "CreateItem",
                    (properties, secret, true).to_variant(),
                    "(oo)",
                )?;
                // A prompt means the collection is locked; Spectra does not drive prompts.
                if made.child_value(1).str() != Some("/") {
                    return Err("The key store is locked. Unlock it, then check again.".into());
                }
                Ok(())
            })
        }
    }

    #[cfg(test)]
    mod tests {
        //! Against a stand-in Secret Service on a private D-Bus bus: it checks
        //! Spectra's calls and replies, not a real GNOME Keyring or KWallet.
        use super::*;
        use std::cell::RefCell;
        use std::io::{BufRead, BufReader};
        use std::process::{Command, Stdio};
        use std::rc::Rc;

        const XML: &str = r#"<node>
 <interface name="org.freedesktop.Secret.Service">
  <method name="OpenSession"><arg type="s" direction="in"/><arg type="v" direction="in"/><arg type="v" direction="out"/><arg type="o" direction="out"/></method>
  <method name="SearchItems"><arg type="a{ss}" direction="in"/><arg type="ao" direction="out"/><arg type="ao" direction="out"/></method>
  <method name="GetSecrets"><arg type="ao" direction="in"/><arg type="o" direction="in"/><arg type="a{o(oayays)}" direction="out"/></method>
 </interface>
 <interface name="org.freedesktop.Secret.Collection">
  <method name="CreateItem"><arg type="a{sv}" direction="in"/><arg type="(oayays)" direction="in"/><arg type="b" direction="in"/><arg type="o" direction="out"/><arg type="o" direction="out"/></method>
 </interface>
 <interface name="org.freedesktop.Secret.Session"><method name="Close"/></interface>
</node>"#;
        const ITEM: &str = "/org/freedesktop/secrets/collection/login/1";
        const SESSION: &str = "/org/freedesktop/secrets/session/s1";

        #[derive(Default)]
        struct Fake {
            items: Vec<(HashMap<String, String>, Vec<u8>)>,
            locked: bool,
            closed: u32,
        }

        /// Serve a stand-in Secret Service on `address` from a thread of its own.
        fn serve(address: String, locked: bool) -> std::sync::mpsc::Receiver<u32> {
            let (ready, wait) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                let ctx = glib::MainContext::new();
                ctx.with_thread_default(|| {
                    let conn = gio::DBusConnection::for_address_sync(
                        &address,
                        gio::DBusConnectionFlags::AUTHENTICATION_CLIENT
                            | gio::DBusConnectionFlags::MESSAGE_BUS_CONNECTION,
                        None,
                        gio::Cancellable::NONE,
                    )
                    .unwrap();
                    conn.call_sync(
                        Some("org.freedesktop.DBus"),
                        "/org/freedesktop/DBus",
                        "org.freedesktop.DBus",
                        "RequestName",
                        Some(&(BUS, 4u32).to_variant()),
                        None,
                        gio::DBusCallFlags::NONE,
                        5000,
                        gio::Cancellable::NONE,
                    )
                    .unwrap();
                    let node = gio::DBusNodeInfo::for_xml(XML).unwrap();
                    let state = Rc::new(RefCell::new(Fake {
                        locked,
                        ..Fake::default()
                    }));
                    let progress = ready.clone();
                    for (object, iface) in [
                        (ROOT, "org.freedesktop.Secret.Service"),
                        (DEFAULT, "org.freedesktop.Secret.Collection"),
                        (SESSION, "org.freedesktop.Secret.Session"),
                    ] {
                        let state = state.clone();
                        let progress = progress.clone();
                        conn.register_object(object, &node.lookup_interface(iface).unwrap())
                            .method_call(move |_, _, _, _, method, params, call| {
                                let mut s = state.borrow_mut();
                                let reply = match method {
                                    "OpenSession" => {
                                        assert_eq!(params.child_value(0).str(), Some("plain"));
                                        ("".to_variant(), path(SESSION).unwrap()).to_variant()
                                    }
                                    "SearchItems" => {
                                        let want = params
                                            .child_value(0)
                                            .get::<HashMap<String, String>>()
                                            .unwrap();
                                        let hit = s.items.iter().any(|(a, _)| *a == want);
                                        let paths = if hit {
                                            vec![path(ITEM).unwrap()]
                                        } else {
                                            vec![]
                                        };
                                        if s.locked {
                                            (Vec::<ObjectPath>::new(), paths).to_variant()
                                        } else {
                                            (paths, Vec::<ObjectPath>::new()).to_variant()
                                        }
                                    }
                                    "GetSecrets" => {
                                        let value = s.items[0].1.clone();
                                        let secret = (
                                            path(SESSION).unwrap(),
                                            Vec::<u8>::new(),
                                            value,
                                            "text/plain",
                                        );
                                        (HashMap::from([(path(ITEM).unwrap(), secret)]),)
                                            .to_variant()
                                    }
                                    "CreateItem" => {
                                        if s.locked {
                                            (path(ITEM).unwrap(), path("/prompt/1").unwrap())
                                                .to_variant()
                                        } else {
                                            let props = params
                                                .child_value(0)
                                                .get::<HashMap<String, Variant>>()
                                                .unwrap();
                                            let attrs = props
                                                ["org.freedesktop.Secret.Item.Attributes"]
                                                .get::<HashMap<String, String>>()
                                                .unwrap();
                                            let value = params
                                                .child_value(1)
                                                .child_value(2)
                                                .get::<Vec<u8>>()
                                                .unwrap();
                                            assert!(
                                                params.child_value(2).get::<bool>().unwrap(),
                                                "replace"
                                            );
                                            s.items.retain(|(a, _)| *a != attrs);
                                            s.items.push((attrs, value));
                                            (path(ITEM).unwrap(), path("/").unwrap()).to_variant()
                                        }
                                    }
                                    "Close" => {
                                        s.closed += 1;
                                        let _ = progress.send(s.closed);
                                        ().to_variant()
                                    }
                                    _ => unreachable!(),
                                };
                                call.return_value(Some(&reply));
                            })
                            .build()
                            .unwrap();
                    }
                    let _ = ready.send(0);
                    glib::MainLoop::new(Some(&ctx), false).run();
                })
                .unwrap();
            });
            wait
        }

        /// A private bus, stopped when dropped (also when a test fails).
        struct Daemon(std::process::Child);

        impl Drop for Daemon {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }

        fn bus() -> Option<(Daemon, String)> {
            let mut daemon = Daemon(
                Command::new("dbus-daemon")
                    .args(["--session", "--nofork", "--print-address=1"])
                    .stdout(Stdio::piped())
                    .stderr(Stdio::null())
                    .spawn()
                    .ok()?,
            );
            let mut line = String::new();
            BufReader::new(daemon.0.stdout.as_mut()?)
                .read_line(&mut line)
                .ok()?;
            Some((daemon, line.trim().to_owned()))
        }

        fn client(address: &str) -> gio::DBusConnection {
            gio::DBusConnection::for_address_sync(
                address,
                gio::DBusConnectionFlags::AUTHENTICATION_CLIENT
                    | gio::DBusConnectionFlags::MESSAGE_BUS_CONNECTION,
                None,
                gio::Cancellable::NONE,
            )
            .unwrap()
        }

        #[test]
        fn the_checkpoint_round_trips_through_a_secret_service() {
            let Some((_daemon, address)) = bus() else {
                eprintln!("dbus-daemon is not installed: Secret Service test not run");
                return;
            };
            let closed = serve(address.clone(), false);
            closed.recv().unwrap();
            let store = SecretService::new(Some(client(&address)), "acct".into());
            let other = SecretService::new(Some(client(&address)), "other".into());
            assert_eq!(store.get(), Ok(None));
            store.set("spectra-audit-1 2 aa").unwrap();
            store.set("spectra-audit-1 3 bb").unwrap();
            assert_eq!(
                store.get().unwrap().as_deref(),
                Some("spectra-audit-1 3 bb")
            );
            assert_eq!(other.get(), Ok(None), "kept per audit folder");
            // Every session Spectra opened (two gets, two sets, one other get) was closed.
            let mut last = 0;
            while let Ok(n) = closed.recv_timeout(std::time::Duration::from_millis(200)) {
                last = n;
            }
            assert_eq!(last, 5);
        }

        /// For checking the desktop app by hand: serve the stand-in on the bus
        /// named by SPECTRA_STAND_IN_BUS until stopped. Not run by default.
        #[test]
        #[ignore = "a helper for manual desktop checks"]
        fn serve_a_stand_in_secret_service() {
            let address = std::env::var("SPECTRA_STAND_IN_BUS").expect("SPECTRA_STAND_IN_BUS");
            serve(address, false).recv().unwrap();
            loop {
                std::thread::park();
            }
        }

        #[test]
        fn a_locked_key_store_is_reported_not_written() {
            let Some((_daemon, address)) = bus() else {
                eprintln!("dbus-daemon is not installed: Secret Service test not run");
                return;
            };
            serve(address.clone(), true).recv().unwrap();
            let store = SecretService::new(Some(client(&address)), "acct".into());
            assert!(store
                .set("spectra-audit-1 2 aa")
                .unwrap_err()
                .contains("locked"));
            assert_eq!(store.get(), Ok(None));
        }
    }
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
mod os {
    use super::KeyStore;

    pub fn open(_account: String) -> Option<Box<dyn KeyStore>> {
        None
    }
}
