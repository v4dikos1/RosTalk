//! The upload archive built from a bundle directory.
//!
//! `Bundle::open` is covered by the unit tests in `release.rs`, because
//! verifying a bundle needs a release signature and the private key is outside
//! the repository. These tests build a [`Bundle`] directly and check the part
//! that is sent to the VPS: the gateway tarball travels under its plain file
//! name with mode 0644, and a bundle without it stays unchanged.

use std::fs;
use std::io::Read as _;
use std::path::{Path, PathBuf};

use rostalk_hosting::{Arch, Bundle, GatewayAsset};

const BINARY: &str = "rostalk-server_1.2.3_linux_amd64";
const GATEWAY: &str = "rostalk-music-gateway_0.9.0_linux_amd64.tar.gz";

struct Fixture {
    _dir: tempfile::TempDir,
    bundle: Bundle,
}

fn fixture(gateway: Option<&[u8]>) -> Fixture {
    let dir = tempfile::tempdir().expect("tempdir");
    let root = dir.path();
    fs::write(root.join("install.sh"), b"#!/bin/sh\nexit 0\n").expect("install.sh");
    fs::write(root.join(BINARY), b"server-binary").expect("binary");
    fs::write(root.join("SHA256SUMS"), b"").expect("sums");
    fs::write(root.join("SHA256SUMS.sig"), b"").expect("signature");
    let gateway = gateway.map(|data| {
        fs::write(root.join(GATEWAY), data).expect("gateway");
        GatewayAsset {
            name: GATEWAY.to_owned(),
            path: root.join(GATEWAY),
        }
    });
    let bundle = Bundle {
        directory: root.to_owned(),
        version: "1.2.3".to_owned(),
        arch: Arch::Amd64,
        binary_name: BINARY.to_owned(),
        binary: root.join(BINARY),
        install_sh: root.join("install.sh"),
        sums: root.join("SHA256SUMS"),
        sums_sig: root.join("SHA256SUMS.sig"),
        release_pub: None,
        gateway,
    };
    Fixture { _dir: dir, bundle }
}

fn entries(data: &[u8]) -> Vec<(String, u32, Vec<u8>)> {
    let decoder = flate2::read::GzDecoder::new(data);
    let mut archive = tar::Archive::new(decoder);
    archive
        .entries()
        .expect("entries")
        .map(|entry| {
            let mut entry = entry.expect("entry");
            let name = entry.path().expect("path").to_string_lossy().into_owned();
            let mode = entry.header().mode().expect("mode");
            let mut contents = Vec::new();
            entry.read_to_end(&mut contents).expect("contents");
            (name, mode, contents)
        })
        .collect()
}

fn find<'a>(entries: &'a [(String, u32, Vec<u8>)], name: &str) -> &'a (String, u32, Vec<u8>) {
    entries
        .iter()
        .find(|(entry, _, _)| entry == name)
        .unwrap_or_else(|| panic!("{name} is missing from the archive"))
}

#[test]
fn a_bundle_without_a_gateway_uploads_only_the_server_files() {
    let fixture = fixture(None);
    let archive = fixture.bundle.tar_stream().expect("tar");
    let entries = entries(&archive);

    assert_eq!(find(&entries, BINARY).1, 0o755);
    assert_eq!(find(&entries, "install.sh").1, 0o755);
    assert_eq!(find(&entries, "SHA256SUMS").1, 0o644);
    assert_eq!(find(&entries, "SHA256SUMS.sig").1, 0o644);
    assert!(!entries.iter().any(|(name, _, _)| name.contains("gateway")));
}

#[test]
fn a_bundle_with_a_gateway_uploads_it_under_its_plain_name() {
    let tarball = b"fake gateway tarball bytes";
    let fixture = fixture(Some(tarball));
    let archive = fixture.bundle.tar_stream().expect("tar");
    let entries = entries(&archive);

    let (name, mode, contents) = find(&entries, GATEWAY);
    assert_eq!(name, GATEWAY);
    assert_eq!(*mode, 0o644);
    assert_eq!(contents.as_slice(), tarball);
    // A plain file name, not an absolute path: `tar -C "$d"` must keep it in
    // the staging directory.
    assert!(!name.starts_with('/'));
    assert!(!name.contains('\\'));
}

#[test]
fn every_archive_member_is_a_plain_file_name() {
    let fixture = fixture(Some(b"gateway"));
    let archive = fixture.bundle.tar_stream().expect("tar");
    for (name, _, _) in entries(&archive) {
        assert_eq!(
            Path::new(&name).file_name(),
            Some(std::ffi::OsStr::new(&name))
        );
        assert!(!PathBuf::from(&name).is_absolute());
    }
}
