//! The server bundle shipped with the client.
//!
//! `make server-bundle` cross-compiles the server from the same commit, signs
//! `SHA256SUMS` with the release key and copies the artefacts next to the
//! client. The installer verifies the signature and the checksums **before**
//! anything is sent, and `install.sh --from-file --sums` verifies them again on
//! the remote machine (ADR 0021).
//!
//! Since P46 the bundle may also carry the optional external music gateway
//! tarball `rostalk-music-gateway_<version>_linux_<arch>.tar.gz`. It is an
//! asset of the same signed release, so it is verified with the same checksum
//! and signature trust and uploaded with the same archive.

use std::fs;
use std::io::Read as _;
use std::path::{Path, PathBuf};

use base64::Engine as _;
use flate2::write::GzEncoder;
use flate2::Compression;
use ring::signature;
use sha2::{Digest, Sha256};

use crate::error::{HostingError, HostingErrorCode, Result};

/// Public half of the release key, the same file `deploy/install.sh` embeds.
const RELEASE_PUB_PEM: &str = include_str!("../../../../../deploy/release.pub");

/// Prefix of the optional music gateway asset in `SHA256SUMS`.
const GATEWAY_PREFIX: &str = "rostalk-music-gateway_";

/// Hard cap for the optional gateway tarball.
///
/// `tar_stream` still assembles the compressed archive in memory because the
/// SSH channel writes stdin as one buffer (`SshSession::run_with_timeout`).
/// Streaming would need a new chunked-stdin API; instead the cap bounds the
/// spike: the tar writer reads each file incrementally, so peak memory is the
/// compressed archive itself, about the size of the gateway tarball. A real
/// ffmpeg + yt-dlp bundle is expected at 100–150 MB; 256 MiB leaves headroom
/// for a larger ffmpeg build while refusing a runaway artefact. The install
/// timeout in `install.rs` is sized for this cap on a slow VPS link.
pub const MAX_GATEWAY_BYTES: u64 = 256 * 1024 * 1024;

/// CPU architecture of the remote machine.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Arch {
    Amd64,
    Arm64,
}

impl Arch {
    /// Maps `uname -m` to a release architecture.
    #[must_use]
    pub fn from_uname(value: &str) -> Option<Self> {
        match value.trim() {
            "x86_64" | "amd64" => Some(Self::Amd64),
            "aarch64" | "arm64" => Some(Self::Arm64),
            _ => None,
        }
    }

    /// Suffix used by `deploy/release.sh`.
    #[must_use]
    pub fn release_name(self) -> &'static str {
        match self {
            Self::Amd64 => "amd64",
            Self::Arm64 => "arm64",
        }
    }
}

/// The optional external music gateway shipped with a bundle.
#[derive(Debug, Clone)]
pub struct GatewayAsset {
    /// Plain file name, `rostalk-music-gateway_<version>_linux_<arch>.tar.gz`.
    ///
    /// It is embedded in the remote shell fragment, so [`Bundle::open`] only
    /// accepts the same restricted charset as the server binary version.
    pub name: String,
    pub path: PathBuf,
}

/// Verified files of one bundle.
#[derive(Debug, Clone)]
pub struct Bundle {
    pub directory: PathBuf,
    pub version: String,
    pub arch: Arch,
    /// `rostalk-server_<version>_linux_<arch>`.
    pub binary_name: String,
    pub binary: PathBuf,
    pub install_sh: PathBuf,
    pub sums: PathBuf,
    pub sums_sig: PathBuf,
    pub release_pub: Option<PathBuf>,
    /// Present when the release also built the optional music gateway. Older
    /// pre-P46 bundles have none and still install the server alone.
    pub gateway: Option<GatewayAsset>,
}

impl Bundle {
    /// Opens and verifies a bundle directory.
    ///
    /// Local verification happens here, before the tar stream is built, so a
    /// corrupted or unsigned bundle never reaches the VPS.
    pub fn open(directory: &Path, arch: Arch) -> Result<Self> {
        Self::open_with_key(directory, arch, RELEASE_PUB_PEM)
    }

    /// [`Self::open`] against an explicit public key.
    ///
    /// Private because the only accepted key is the embedded release key;
    /// tests use a throwaway key to build signed bundles without the release
    /// secret.
    fn open_with_key(directory: &Path, arch: Arch, public_key_pem: &str) -> Result<Self> {
        if !directory.is_dir() {
            return Err(HostingError::new(
                HostingErrorCode::BundleMissing,
                "The client has no server bundle. Build it with `make server-bundle` or set ROSTALK_SERVER_BUNDLE.",
            )
            .with_detail(format!("missing directory {}", directory.display())));
        }

        let sums = directory.join("SHA256SUMS");
        let sums_sig = directory.join("SHA256SUMS.sig");
        let install_sh = directory.join("install.sh");
        for required in [&sums, &sums_sig, &install_sh] {
            if !required.is_file() {
                return Err(HostingError::new(
                    HostingErrorCode::BundleMissing,
                    "The server bundle is incomplete. Rebuild it with `make server-bundle`.",
                )
                .with_detail(format!("missing {}", required.display())));
            }
        }

        let sums_bytes = fs::read(&sums)?;
        let signature = fs::read(&sums_sig)?;
        verify_release_signature_with(public_key_pem, &sums_bytes, &signature)?;

        let listed = parse_sums(&sums_bytes)?;
        let version = listed
            .keys()
            .find_map(|name| version_from_asset(name, arch))
            .ok_or_else(|| {
                HostingError::new(
                    HostingErrorCode::BundleMissing,
                    "The server bundle has no binary for this architecture.",
                )
                .with_detail(format!("no rostalk-server_*_linux_{}", arch.release_name()))
            })?;
        let binary_name = format!("rostalk-server_{version}_linux_{}", arch.release_name());
        let binary = directory.join(&binary_name);
        if !binary.is_file() {
            return Err(HostingError::new(
                HostingErrorCode::BundleMissing,
                "The server bundle is incomplete. Rebuild it with `make server-bundle`.",
            )
            .with_detail(format!("missing {}", binary.display())));
        }

        // The signature covers the checksum file; the checksums cover every
        // file we send, including install.sh and the public-key copy.
        for (name, path) in [(binary_name.as_str(), &binary), ("install.sh", &install_sh)] {
            verify_checksum(&listed, name, path)?;
        }
        let release_pub = directory.join("release.pub");
        let release_pub = if release_pub.is_file() {
            verify_checksum(&listed, "release.pub", &release_pub)?;
            Some(release_pub)
        } else {
            None
        };

        // A gateway file on disk is part of this bundle: it must be listed in
        // the signed checksums and match them. An unlisted file is a broken
        // package, not something to silently skip.
        let gateway = match find_gateway_file(directory, arch)? {
            Some(name) => {
                let path = directory.join(&name);
                let size = fs::metadata(&path)?.len();
                if size > MAX_GATEWAY_BYTES {
                    return Err(HostingError::new(
                        HostingErrorCode::ReleaseInvalid,
                        "The server bundle carries a music gateway archive that is too large to upload safely. Rebuild the release bundle.",
                    )
                    .with_detail(format!(
                        "{name}: {size} bytes, limit {MAX_GATEWAY_BYTES}"
                    )));
                }
                verify_checksum(&listed, &name, &path)?;
                Some(GatewayAsset { name, path })
            }
            None => None,
        };

        Ok(Self {
            directory: directory.to_owned(),
            version,
            arch,
            binary_name,
            binary,
            install_sh,
            sums,
            sums_sig,
            release_pub,
            gateway,
        })
    }

    /// Builds the gzip-compressed tar stream for one `exec` channel.
    ///
    /// Paths are plain file names, never absolute, so `tar` cannot write outside
    /// the temporary directory chosen by the remote side. Every file is read
    /// through a [`std::fs::File`] in chunks instead of `fs::read`, and the
    /// output buffer is reserved up front, so the gateway tarball is not
    /// duplicated in memory and growth does not copy the archive: peak usage is
    /// the compressed archive plus one read buffer. [`MAX_GATEWAY_BYTES`] bounds
    /// it.
    pub fn tar_stream(&self) -> Result<Vec<u8>> {
        let mut files: Vec<(&str, &Path, u32)> = vec![
            ("install.sh", self.install_sh.as_path(), 0o755),
            (self.binary_name.as_str(), self.binary.as_path(), 0o755),
            ("SHA256SUMS", self.sums.as_path(), 0o644),
            ("SHA256SUMS.sig", self.sums_sig.as_path(), 0o644),
        ];
        if let Some(path) = &self.release_pub {
            files.push(("release.pub", path.as_path(), 0o644));
        }
        if let Some(gateway) = &self.gateway {
            files.push((gateway.name.as_str(), gateway.path.as_path(), 0o644));
        }

        // Gzip output of incompressible data is a hair larger than its input,
        // and tar adds a header per member. Reserving that bound up front
        // avoids the double-buffer spike of `Vec` growth while the gateway is
        // appended.
        let total: u64 = files
            .iter()
            .map(|(_, path, _)| fs::metadata(path).map(|meta| meta.len()).unwrap_or(0))
            .sum();
        let capacity = usize::try_from(
            total
                .saturating_add(total / 1000)
                .saturating_add(1024 * 1024),
        )
        .unwrap_or(0);
        let encoder = GzEncoder::new(Vec::with_capacity(capacity), Compression::default());
        let mut builder = tar::Builder::new(encoder);

        for (name, path, mode) in files {
            append_file(&mut builder, name, path, mode)?;
        }

        let encoder = builder.into_inner().map_err(|error| {
            HostingError::new(
                HostingErrorCode::Internal,
                "Could not assemble the upload archive.",
            )
            .with_detail(error.to_string())
        })?;
        let data = encoder.finish().map_err(|error| {
            HostingError::new(
                HostingErrorCode::Internal,
                "Could not compress the upload archive.",
            )
            .with_detail(error.to_string())
        })?;
        Ok(data)
    }
}

/// Appends one regular file, streaming it into the archive.
fn append_file<W: std::io::Write>(
    builder: &mut tar::Builder<W>,
    name: &str,
    path: &Path,
    mode: u32,
) -> Result<()> {
    let file = fs::File::open(path)?;
    let size = file.metadata()?.len();
    let mut header = tar::Header::new_gnu();
    header.set_size(size);
    header.set_mode(mode);
    header.set_mtime(0);
    header.set_cksum();
    builder
        .append_data(&mut header, name, file)
        .map_err(|error| {
            HostingError::new(
                HostingErrorCode::Internal,
                "Could not assemble the upload archive.",
            )
            .with_detail(error.to_string())
        })
}

/// Finds the gateway tarball for one architecture in the bundle directory.
///
/// Returns the plain file name. The asset name is validated so it can be
/// embedded into the remote shell fragment without quoting: the version part
/// uses the same restricted charset as the server binary version.
fn find_gateway_file(directory: &Path, arch: Arch) -> Result<Option<String>> {
    let mut found = Vec::new();
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        if is_gateway_asset(&name, arch) {
            found.push(name);
        }
    }
    found.sort();
    match found.len() {
        0 => Ok(None),
        1 => Ok(found.pop()),
        _ => Err(HostingError::new(
            HostingErrorCode::ReleaseInvalid,
            "The server bundle contains more than one music gateway archive for this architecture. Rebuild it with `make server-bundle`.",
        )
        .with_detail(found.join(", "))),
    }
}

/// Verifies an Ed25519 signature over the checksum file.
fn verify_release_signature_with(
    public_key_pem: &str,
    sums: &[u8],
    signature: &[u8],
) -> Result<()> {
    let key = parse_release_public_key(public_key_pem)?;
    signature::UnparsedPublicKey::new(&signature::ED25519, key)
        .verify(sums, signature)
        .map_err(|_| {
            HostingError::new(
                HostingErrorCode::ReleaseInvalid,
                "The server bundle signature is not valid for the built-in RosTalk release key. Refusing to install.",
            )
        })
}

/// Parses an Ed25519 SubjectPublicKeyInfo PEM into the raw key.
pub fn parse_release_public_key(pem: &str) -> Result<[u8; 32]> {
    let body: String = pem
        .lines()
        .filter(|line| !line.starts_with("-----"))
        .collect::<Vec<_>>()
        .join("");
    let der = base64::engine::general_purpose::STANDARD
        .decode(body.trim())
        .map_err(|error| {
            HostingError::new(
                HostingErrorCode::ReleaseInvalid,
                "The built-in release public key is not valid.",
            )
            .with_detail(error.to_string())
        })?;
    // SubjectPublicKeyInfo for Ed25519: 12-byte prefix, then the 32-byte key.
    const PREFIX: [u8; 12] = [
        0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
    ];
    if der.len() != 44 || der[..12] != PREFIX {
        return Err(HostingError::new(
            HostingErrorCode::ReleaseInvalid,
            "The built-in release public key is not an Ed25519 key.",
        ));
    }
    let mut key = [0u8; 32];
    key.copy_from_slice(&der[12..]);
    Ok(key)
}

fn parse_sums(data: &[u8]) -> Result<std::collections::BTreeMap<String, String>> {
    let text = std::str::from_utf8(data).map_err(|error| {
        HostingError::new(
            HostingErrorCode::ReleaseInvalid,
            "SHA256SUMS is not valid UTF-8.",
        )
        .with_detail(error.to_string())
    })?;
    let mut map = std::collections::BTreeMap::new();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let mut parts = line.split_whitespace();
        let Some(hash) = parts.next() else { continue };
        let Some(name) = parts.next() else { continue };
        let name = name.trim_start_matches('*');
        if hash.len() != 64 || !hash.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err(HostingError::new(
                HostingErrorCode::ReleaseInvalid,
                "SHA256SUMS contains a malformed line.",
            ));
        }
        map.insert(name.to_owned(), hash.to_ascii_lowercase());
    }
    if map.is_empty() {
        return Err(HostingError::new(
            HostingErrorCode::ReleaseInvalid,
            "SHA256SUMS is empty.",
        ));
    }
    Ok(map)
}

fn verify_checksum(
    listed: &std::collections::BTreeMap<String, String>,
    name: &str,
    path: &Path,
) -> Result<()> {
    let expected = listed.get(name).ok_or_else(|| {
        HostingError::new(
            HostingErrorCode::ReleaseInvalid,
            "The server bundle is signed but a file is not listed in SHA256SUMS.",
        )
        .with_detail(name.to_owned())
    })?;
    let actual = hash_file(path)?;
    if &actual != expected {
        return Err(HostingError::new(
            HostingErrorCode::ReleaseInvalid,
            "A server bundle file does not match its checksum. Refusing to install.",
        )
        .with_detail(format!("{name}: expected {expected}, got {actual}")));
    }
    Ok(())
}

/// SHA-256 of one file, read in chunks so a large gateway tarball is not
/// copied into memory just to verify it.
fn hash_file(path: &Path) -> Result<String> {
    let mut file = fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn version_from_asset(name: &str, arch: Arch) -> Option<String> {
    let rest = name.strip_prefix("rostalk-server_")?;
    let version = rest.strip_suffix(&format!("_linux_{}", arch.release_name()))?;
    valid_asset_version(version).then(|| version.to_owned())
}

fn gateway_version_from_asset(name: &str, arch: Arch) -> Option<String> {
    let rest = name.strip_prefix(GATEWAY_PREFIX)?;
    let version = rest.strip_suffix(&format!("_linux_{}.tar.gz", arch.release_name()))?;
    valid_asset_version(version).then(|| version.to_owned())
}

fn is_gateway_asset(name: &str, arch: Arch) -> bool {
    gateway_version_from_asset(name, arch).is_some()
}

/// The version becomes part of a remote file name embedded in the installer
/// shell fragment. Releases use a commit hash or a semver, so anything else is
/// refused instead of being quoted.
fn valid_asset_version(version: &str) -> bool {
    !version.is_empty()
        && version
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-' | b'+'))
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::signature::KeyPair as _;

    const PEM: &str = include_str!("../../../../../deploy/release.pub");

    fn test_key() -> signature::Ed25519KeyPair {
        let pkcs8 = signature::Ed25519KeyPair::generate_pkcs8(&ring::rand::SystemRandom::new())
            .expect("pkcs8");
        signature::Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).expect("key")
    }

    fn public_pem(key: &signature::Ed25519KeyPair) -> String {
        // SubjectPublicKeyInfo header for Ed25519, the same prefix
        // `parse_release_public_key` expects.
        const PREFIX: [u8; 12] = [
            0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
        ];
        let mut der = PREFIX.to_vec();
        der.extend_from_slice(key.public_key().as_ref());
        format!(
            "-----BEGIN PUBLIC KEY-----\n{}\n-----END PUBLIC KEY-----\n",
            base64::engine::general_purpose::STANDARD.encode(der)
        )
    }

    /// Writes `files` and a matching signed `SHA256SUMS` into `directory`.
    fn write_signed_bundle(
        directory: &Path,
        files: &[(&str, &[u8])],
        key: &signature::Ed25519KeyPair,
    ) {
        let mut sums = String::new();
        for (name, data) in files {
            fs::write(directory.join(name), data).expect("write asset");
            sums.push_str(&format!("{}  {name}\n", hex::encode(Sha256::digest(data))));
        }
        fs::write(directory.join("SHA256SUMS"), &sums).expect("write sums");
        fs::write(
            directory.join("SHA256SUMS.sig"),
            key.sign(sums.as_bytes()).as_ref(),
        )
        .expect("write signature");
    }

    fn archive_entries(data: &[u8]) -> Vec<(String, u32, Vec<u8>)> {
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

    #[test]
    fn embedded_key_is_ed25519() {
        let key = parse_release_public_key(PEM).expect("key");
        assert_eq!(key.len(), 32);
        assert_eq!(
            hex::encode(key),
            "f03a7aef7434963da856855653f66d60d3a59ea3123eaf044e9a5b73bb5ab1b7"
        );
    }

    #[test]
    fn bad_signature_is_rejected() {
        let error =
            verify_release_signature_with(PEM, b"not sums", b"not a signature").unwrap_err();
        assert_eq!(error.code, HostingErrorCode::ReleaseInvalid);
    }

    #[test]
    fn architecture_names() {
        assert_eq!(Arch::from_uname("x86_64"), Some(Arch::Amd64));
        assert_eq!(Arch::from_uname("aarch64"), Some(Arch::Arm64));
        assert_eq!(Arch::from_uname("riscv64"), None);
        assert_eq!(
            version_from_asset("rostalk-server_1.2.3_linux_amd64", Arch::Amd64),
            Some("1.2.3".to_owned())
        );
        assert_eq!(
            version_from_asset("rostalk-server_dev_linux_arm64", Arch::Arm64),
            Some("dev".to_owned())
        );
        assert_eq!(
            version_from_asset("rostalk-server_1.2.3_linux_arm64", Arch::Amd64),
            None
        );
        // The version is embedded in a remote shell fragment: no separators.
        for hostile in [
            "rostalk-server_../x_linux_amd64",
            "rostalk-server_a b_linux_amd64",
            "rostalk-server_a;id_linux_amd64",
            "rostalk-server_$(id)_linux_amd64",
        ] {
            assert_eq!(version_from_asset(hostile, Arch::Amd64), None, "{hostile}");
        }
    }

    #[test]
    fn checksum_parser_rejects_malformed_lines() {
        assert!(parse_sums(b"abc file\n").is_err());
        let map = parse_sums(format!("{}  install.sh\n", "a".repeat(64)).as_bytes()).expect("map");
        assert!(map.contains_key("install.sh"));
    }

    const BINARY: &str = "rostalk-server_1.2.3_linux_amd64";
    const GATEWAY: &str = "rostalk-music-gateway_0.9.0_linux_amd64.tar.gz";

    #[test]
    fn a_bundle_without_a_gateway_stays_valid() {
        let key = test_key();
        let directory = tempfile::tempdir().expect("tempdir");
        write_signed_bundle(
            directory.path(),
            &[("install.sh", b"#!/bin/sh\n"), (BINARY, b"server-binary")],
            &key,
        );

        let bundle = Bundle::open_with_key(directory.path(), Arch::Amd64, &public_pem(&key))
            .expect("a pre-P46 bundle must still open");
        assert!(bundle.gateway.is_none());
        let entries = archive_entries(&bundle.tar_stream().expect("tar"));
        assert!(!entries
            .iter()
            .any(|(name, _, _)| name.starts_with(GATEWAY_PREFIX)));
    }

    #[test]
    fn a_bundle_with_a_gateway_verifies_and_uploads_it() {
        let key = test_key();
        let directory = tempfile::tempdir().expect("tempdir");
        let tarball = b"fake gateway tarball bytes";
        write_signed_bundle(
            directory.path(),
            &[
                ("install.sh", b"#!/bin/sh\n"),
                (BINARY, b"server-binary"),
                (GATEWAY, tarball),
            ],
            &key,
        );

        let bundle = Bundle::open_with_key(directory.path(), Arch::Amd64, &public_pem(&key))
            .expect("gateway bundle opens");
        let gateway = bundle.gateway.as_ref().expect("gateway asset");
        assert_eq!(gateway.name, GATEWAY);
        assert_eq!(gateway.path, directory.path().join(GATEWAY));

        let entries = archive_entries(&bundle.tar_stream().expect("tar"));
        let (_, mode, contents) = entries
            .iter()
            .find(|(name, _, _)| name == GATEWAY)
            .expect("the gateway must be in the upload archive");
        assert_eq!(*mode, 0o644);
        assert_eq!(contents.as_slice(), tarball);
    }

    #[test]
    fn a_tampered_gateway_blocks_the_bundle_before_upload() {
        let key = test_key();
        let directory = tempfile::tempdir().expect("tempdir");
        write_signed_bundle(
            directory.path(),
            &[
                ("install.sh", b"#!/bin/sh\n"),
                (BINARY, b"server-binary"),
                (GATEWAY, b"original gateway"),
            ],
            &key,
        );
        fs::write(directory.path().join(GATEWAY), b"tampered gateway").expect("tamper");

        let error = Bundle::open_with_key(directory.path(), Arch::Amd64, &public_pem(&key))
            .expect_err("a wrong gateway checksum must refuse the install");
        assert_eq!(error.code, HostingErrorCode::ReleaseInvalid);
        assert_eq!(
            error.detail.as_deref().map(str::to_owned),
            Some(format!(
                "{GATEWAY}: expected {}, got {}",
                hex::encode(Sha256::digest(b"original gateway")),
                hex::encode(Sha256::digest(b"tampered gateway"))
            ))
        );
    }

    #[test]
    fn an_unlisted_gateway_is_refused() {
        let key = test_key();
        let directory = tempfile::tempdir().expect("tempdir");
        write_signed_bundle(
            directory.path(),
            &[("install.sh", b"#!/bin/sh\n"), (BINARY, b"server-binary")],
            &key,
        );
        fs::write(directory.path().join(GATEWAY), b"not in SHA256SUMS").expect("stray gateway");

        let error = Bundle::open_with_key(directory.path(), Arch::Amd64, &public_pem(&key))
            .expect_err("an unlisted gateway must refuse the install");
        assert_eq!(error.code, HostingErrorCode::ReleaseInvalid);
        assert!(
            error.detail.as_deref().unwrap_or("").contains(GATEWAY),
            "detail: {:?}",
            error.detail
        );
    }

    #[test]
    fn gateway_asset_names_are_restricted_to_the_safe_charset() {
        assert!(is_gateway_asset(GATEWAY, Arch::Amd64));
        assert!(!is_gateway_asset(GATEWAY, Arch::Arm64));
        for hostile in [
            "rostalk-music-gateway_../x_linux_amd64.tar.gz",
            "rostalk-music-gateway_a b_linux_amd64.tar.gz",
            "rostalk-music-gateway_$(id)_linux_amd64.tar.gz",
            "rostalk-music-gateway__linux_amd64.tar.gz",
            "rostalk-music-gateway_1.0_linux_amd64.zip",
        ] {
            assert!(!is_gateway_asset(hostile, Arch::Amd64), "{hostile}");
        }
    }
}
