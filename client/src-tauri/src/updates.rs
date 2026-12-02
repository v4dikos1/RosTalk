//! Signed in-app updates (stage 6.2, default source since P13).
//!
//! The shell reads the update source from `ROSTALK_UPDATE_SOURCE` or, when that
//! is empty, from [`ClientSettings::update_source`] (ADR 0019). When neither is
//! set, the official GitHub release of the repository the client was built for
//! is used (ADR 0026): `https://github.com/<repo>/releases/latest/download/
//! latest.json`, where `<repo>` comes from `ROSTALK_RELEASE_REPO` at build time
//! (`make release RELEASE_REPO=…`). The source can be:
//!
//! * `https://…/latest.json` — a static manifest served over TLS;
//! * a local directory containing `latest.json` and the installer, for a
//!   LAN share or an offline test. A directory manifest references its files by
//!   relative name, not by an absolute URL.
//!
//! Both paths use `tauri-plugin-updater` for the manifest, the minisign
//! signature (the public key is in `tauri.conf.json`) and the Windows
//! installer. A local directory is read by us and handed to
//! [`tauri_plugin_updater::Updater::restore_update`]; the signature is still
//! checked by the plugin before anything is executed, and `restore_update`
//! additionally binds the signed version to the announced one.
//!
//! The update never starts on its own: the UI checks, shows the version and
//! asks before installing. Installing exits the client (a Windows installer
//! limitation) and the NSIS installer restarts it, so this is the one point
//! where a conversation is interrupted — and only after the user confirms.

use std::path::{Component, Path, PathBuf};

use rostalk_core::{CoreError, CoreErrorCode, CoreHandle, PendingMandatory};
#[cfg(test)]
use semver::Version;
use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use tauri_plugin_updater::{Error as UpdaterError, Update, UpdaterExt};
use tauri_specta::Event as _;
use url::Url;

/// Environment variable that overrides the settings value. Useful for a
/// support run and for the local update smoke test.
pub const SOURCE_ENV: &str = "ROSTALK_UPDATE_SOURCE";

/// Repository whose GitHub releases are the default update source. Set at
/// build time by `make release RELEASE_REPO=owner/name` (build.rs reruns when
/// it changes); the fallback is the project repository.
pub const RELEASE_REPO: &str = match option_env!("ROSTALK_RELEASE_REPO") {
    Some(repo) => repo,
    None => "v4dikos1/RosTalk",
};

/// The official update manifest: the `latest.json` asset of the newest
/// GitHub release. GitHub answers with a redirect to its download host, which
/// the updater's HTTP client follows; the signature check does not depend on
/// the transport.
#[must_use]
pub fn default_source() -> String {
    format!("https://github.com/{RELEASE_REPO}/releases/latest/download/latest.json")
}

/// The source actually used: environment, then settings, then the official
/// release manifest.
#[must_use]
pub fn effective_source(setting: Option<&str>, environment: Option<&str>) -> String {
    source_from(setting, environment).unwrap_or_else(default_source)
}

/// Largest installer accepted from a directory source, bytes. The Windows
/// installer is a few megabytes; this bounds an accidental huge file.
const MAX_ARTIFACT_BYTES: u64 = 256 * 1024 * 1024;

/// Endpoint used only to build an [`Updater`] for a directory source.
/// `restore_update` does not make a request; the host is reserved by RFC 2606.
const DIRECTORY_ENDPOINT: &str = "https://updates.invalid/latest.json";

/// One available release, as shown in the settings window.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    /// Version of the running client.
    pub current_version: String,
    /// Version announced by the manifest.
    pub version: String,
    /// Release notes from the manifest, if any.
    pub notes: Option<String>,
    /// RFC 3339 publish date, if any.
    pub date: Option<String>,
    /// True when the manifest requires this release (P40, ADR 0019). The
    /// client then blocks the main window until the install starts.
    #[serde(default)]
    pub mandatory: bool,
    /// Source description without credentials or query strings.
    pub source: String,
}

/// Result of a manual update check.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheck {
    /// Always true since P13: without a configured source the official release
    /// manifest is used. Kept so the IPC shape stays the same.
    pub configured: bool,
    /// Source description, for the settings window.
    pub source: Option<String>,
    /// Version of the running client.
    pub current_version: String,
    /// A newer signed release, if one was found.
    pub available: Option<UpdateInfo>,
}

/// Download progress sent to the window while an update installs.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type, tauri_specta::Event,
)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgressEvent {
    /// Bytes received so far.
    pub downloaded: u64,
    /// Total size when the source announced it.
    pub total: Option<u64>,
}

/// Where an update comes from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UpdateSource {
    /// A `latest.json` manifest served over HTTPS.
    Url(Url),
    /// A directory with `latest.json` and the installer.
    Directory(PathBuf),
}

impl UpdateSource {
    /// Source description that is safe to show: no userinfo, query or fragment.
    fn describe(&self) -> String {
        match self {
            Self::Url(url) => {
                let mut clean = url.clone();
                let _ = clean.set_username("");
                let _ = clean.set_password(None);
                clean.set_query(None);
                clean.set_fragment(None);
                clean.to_string()
            }
            Self::Directory(path) => path.display().to_string(),
        }
    }
}

/// Picks the configured source: the environment wins over the settings so a
/// deployment can point an installed client at a mirror without touching the
/// UI. An empty value means "not configured".
#[must_use]
pub fn source_from(setting: Option<&str>, environment: Option<&str>) -> Option<String> {
    let value = environment
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .or_else(|| setting.map(str::trim).filter(|value| !value.is_empty()))?;
    Some(value.to_owned())
}

/// Parses a source string. Remote sources must use HTTPS; everything else is
/// treated as a directory. A path is canonicalised, so the manifest and the
/// installer cannot escape it through a relative name.
pub fn resolve_source(raw: &str) -> Result<UpdateSource, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("the update source is empty".to_owned());
    }
    if trimmed.starts_with("https://") || trimmed.starts_with("HTTPS://") {
        let url = Url::parse(trimmed).map_err(|_| "the update URL is malformed".to_owned())?;
        return Ok(UpdateSource::Url(url));
    }
    if trimmed.contains("://") {
        return Err(
            "an update URL must use https; use a local directory for offline files".to_owned(),
        );
    }
    let path = PathBuf::from(trimmed);
    if !path.is_absolute() {
        return Err("a local update source must be an absolute directory path".to_owned());
    }
    if !path.is_dir() {
        return Err("the local update directory does not exist".to_owned());
    }
    let path = std::fs::canonicalize(&path)
        .map_err(|_| "the local update directory cannot be read".to_owned())?;
    Ok(UpdateSource::Directory(plain_path(path)))
}

/// Removes the Windows verbatim prefix (`\\?\`), which `Url::from_file_path`
/// rejects. `canonicalize` adds it on Windows; a directory source still needs a
/// normal absolute path for file URLs. UNC verbatim paths keep their server and
/// share.
fn plain_path(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        return PathBuf::from(rest);
    }
    path
}

/// How often the client checks for updates on its own (P34, ADR 0019).
pub const CHECK_INTERVAL_SECONDS: u64 = 24 * 60 * 60;

/// How long a mandatory release stays remembered while the source is
/// unreachable (P40). A forgotten record must not block the client forever.
pub const PENDING_MANDATORY_TTL_SECONDS: u64 = 7 * 24 * 60 * 60;

/// True when the automatic check may run: no stamp at all, a broken stamp (one
/// in the future, from a clock that moved back) or one older than a day.
#[must_use]
pub fn needs_check(now: u64, last: Option<u64>) -> bool {
    match last {
        Some(last) if last <= now => now - last >= CHECK_INTERVAL_SECONDS,
        _ => true,
    }
}

/// True while a remembered mandatory release still counts (P40).
///
/// A stamp in the future means the clock moved back; the requirement is kept
/// rather than dropped, because dropping it would let the user past an update
/// they were already told about.
#[must_use]
pub fn pending_is_fresh(now: u64, pending: &PendingMandatory) -> bool {
    if pending.seen_at > now {
        return true;
    }
    now - pending.seen_at < PENDING_MANDATORY_TTL_SECONDS
}

/// The record to show, or `None` once it is seven days old (P40).
#[must_use]
pub fn fresh_pending(now: u64, pending: Option<PendingMandatory>) -> Option<PendingMandatory> {
    pending.filter(|pending| pending_is_fresh(now, pending))
}

/// Whether the startup check may run (P40).
///
/// A fresh mandatory record lifts the daily throttle so every launch asks the
/// source again; anything else keeps the P34 behaviour.
#[must_use]
pub fn check_allowed(now: u64, last: Option<u64>, pending: Option<&PendingMandatory>) -> bool {
    let mandatory_pending = pending.is_some_and(|pending| pending_is_fresh(now, pending));
    mandatory_pending || needs_check(now, last)
}

/// What a successful check leaves in the pending record (P40).
///
/// The plugin only hands over a strictly newer release, so a mandatory flag on
/// any older or equal announcement never reaches this function and the record
/// is cleared.
#[must_use]
pub fn pending_after(now: u64, available: Option<&UpdateInfo>) -> Option<PendingMandatory> {
    available
        .filter(|info| info.mandatory)
        .map(|info| PendingMandatory {
            version: info.version.clone(),
            seen_at: now,
        })
}

/// Reads the `mandatory` flag from a manifest (P40).
///
/// Only the JSON boolean `true` counts: a missing flag, `false`, a string or a
/// number keeps the update optional.
#[must_use]
pub fn manifest_mandatory(raw: &serde_json::Value) -> bool {
    raw.get("mandatory")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
}

/// Unix seconds now, 0 when the clock is before the epoch.
fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs())
}

/// The automatic check at startup (P34, ADR 0019).
///
/// Runs at most once per [`CHECK_INTERVAL_SECONDS`], except while a mandatory
/// release is remembered (P40): then every launch asks the source again. The
/// attempt is stamped in the settings **before** the request, so an offline
/// start or a missing manifest is not retried on every launch. Failures come
/// back as errors for the log; the startup path stays silent. The manual
/// [`check_for_update`] is not throttled and does not touch the stamp.
pub async fn maybe_check_for_update(
    app: &AppHandle,
    core: &CoreHandle,
) -> Result<Option<UpdateInfo>, CoreError> {
    let now = unix_now();
    let pending = live_pending(app, core);
    let settings = core.settings();
    if !check_allowed(now, settings.last_update_check, pending.as_ref()) {
        return Ok(None);
    }

    // The attempt is stamped before the request, on its own path: an offline
    // start, a missing manifest or a bad signature must not turn every launch
    // into a retry. A failed write only loses the throttle for this run.
    if let Err(error) = core.remember_update_check(now) {
        log::warn!("could not remember the update check time: {error}");
    }

    Ok(check_for_update(app, core).await?.available)
}

/// True when the pending record names the version that is already running.
///
/// The installer restarts the client before the shell can clear the record, so
/// an update that did install must not come back as a requirement (P40).
#[must_use]
pub fn pending_is_installed(current: &str, pending: &PendingMandatory) -> bool {
    let normalize = |value: &str| {
        value
            .trim()
            .trim_start_matches('v')
            .trim_start_matches('V')
            .to_owned()
    };
    normalize(current) == normalize(&pending.version)
}

/// The pending record that still requires an update (P40).
///
/// Expired records and records that name the running version are dropped, so
/// the daily throttle applies again.
fn live_pending(app: &AppHandle, core: &CoreHandle) -> Option<PendingMandatory> {
    let now = unix_now();
    let current = app.package_info().version.to_string();
    let stored = core.pending_mandatory();
    let live = fresh_pending(now, stored.clone())
        .filter(|pending| !pending_is_installed(&current, pending));
    if live.is_none() && stored.is_some() {
        if let Err(error) = core.set_pending_mandatory(None) {
            log::warn!("could not drop the obsolete mandatory update record: {error}");
        }
    }
    live
}

/// The mandatory release already seen, for the fail-open window (P40).
///
/// `None` once the record is seven days old or names the installed version. A
/// failed check leaves the store alone, so the caller can ask the user instead
/// of letting them in silently.
#[must_use]
pub fn pending_mandatory(app: &AppHandle, core: &CoreHandle) -> Option<PendingMandatory> {
    live_pending(app, core)
}

/// Checks the configured source for a newer release.
///
/// A successful answer also updates the pending mandatory record (P40): a newer
/// mandatory release is remembered, any other answer clears it. A failed check
/// changes nothing.
pub async fn check_for_update(
    app: &AppHandle,
    core: &CoreHandle,
) -> Result<UpdateCheck, CoreError> {
    let settings = core.settings();
    let current_version = app.package_info().version.to_string();
    let environment = std::env::var(SOURCE_ENV).ok();
    let raw = effective_source(settings.update_source.as_deref(), environment.as_deref());
    let source = resolve_source(&raw)
        .map_err(|message| CoreError::new(CoreErrorCode::InvalidRequest, message))?;
    let described = source.describe();
    let update = match &source {
        UpdateSource::Url(url) => check_url(app, url.clone()).await?,
        UpdateSource::Directory(directory) => check_directory(app, directory.clone())?,
    };
    let available = update.as_ref().map(|update| UpdateInfo {
        current_version: update.current_version.clone(),
        version: update.version.clone(),
        notes: update.body.clone(),
        // Keep the manifest's RFC 3339 string; `OffsetDateTime`'s Display
        // is not understood by JavaScript's Date parser.
        date: update
            .raw_json
            .get("pub_date")
            .and_then(serde_json::Value::as_str)
            .map(str::to_owned),
        mandatory: manifest_mandatory(&update.raw_json),
        source: described.clone(),
    });
    let pending = pending_after(unix_now(), available.as_ref());
    if let Err(error) = core.set_pending_mandatory(pending) {
        log::warn!("could not remember the mandatory update: {error}");
    }
    Ok(UpdateCheck {
        configured: true,
        source: Some(described),
        current_version,
        available,
    })
}

/// Downloads and installs the release announced by the configured source.
///
/// The caller must have shown the version to the user first. On Windows the
/// plugin starts the NSIS installer and exits the process; the installer
/// restarts the client when it finishes. The pending mandatory record is
/// cleared after a successful install; on Windows the installer exits the
/// process first, so the next launch also ignores a record that names the
/// version it is running (P40).
pub async fn install_update(app: &AppHandle, core: &CoreHandle) -> Result<(), CoreError> {
    let settings = core.settings();
    let environment = std::env::var(SOURCE_ENV).ok();
    let raw = effective_source(settings.update_source.as_deref(), environment.as_deref());
    let source = resolve_source(&raw)
        .map_err(|message| CoreError::new(CoreErrorCode::InvalidRequest, message))?;

    match source {
        UpdateSource::Url(url) => {
            let update = check_url(app, url).await?.ok_or_else(no_update_error)?;
            let handle = app.clone();
            let mut last_emit = 0_u64;
            update
                .download_and_install(
                    move |chunk, total| {
                        last_emit = last_emit.saturating_add(chunk as u64);
                        emit_progress(&handle, last_emit, total);
                    },
                    || {},
                )
                .await
                .map_err(updater_error)?;
        }
        UpdateSource::Directory(directory) => {
            let update = check_directory(app, directory.clone())?.ok_or_else(no_update_error)?;
            let artifact = directory_artifact(&update)?;
            let size = std::fs::metadata(&artifact)
                .map_err(|_| {
                    CoreError::new(CoreErrorCode::Internal, "the update package cannot be read")
                })?
                .len();
            if size == 0 || size > MAX_ARTIFACT_BYTES {
                return Err(CoreError::new(
                    CoreErrorCode::Internal,
                    "the update package has an unexpected size",
                ));
            }
            emit_progress(app, 0, Some(size));
            let bytes = std::fs::read(&artifact).map_err(|_| {
                CoreError::new(CoreErrorCode::Internal, "the update package cannot be read")
            })?;
            emit_progress(app, bytes.len() as u64, Some(size));
            update.install(bytes).map_err(updater_error)?;
        }
    }
    if let Err(error) = core.set_pending_mandatory(None) {
        log::warn!("could not clear the mandatory update record: {error}");
    }
    Ok(())
}

/// Remote manifest: the plugin fetches it over TLS, compares versions and
/// verifies the installer signature on download.
async fn check_url(app: &AppHandle, url: Url) -> Result<Option<Update>, CoreError> {
    let updater = app
        .updater_builder()
        .endpoints(vec![url])
        .map_err(updater_error)?
        .build()
        .map_err(updater_error)?;
    updater.check().await.map_err(updater_error)
}

/// Local manifest: read `latest.json`, rewrite relative package names into
/// `file:` URLs inside the same directory, and let the plugin apply its target
/// and version selection.
fn check_directory(app: &AppHandle, directory: PathBuf) -> Result<Option<Update>, CoreError> {
    check_directory_inner(app, directory).map_err(|error| {
        // Directory paths and a local manifest are not secrets; the technical
        // reason is what a support run needs. Remote errors are not logged
        // because a signed URL may carry a token.
        log::warn!("local update check failed: {error}");
        error
    })
}

fn check_directory_inner(app: &AppHandle, directory: PathBuf) -> Result<Option<Update>, CoreError> {
    let manifest_path = directory.join("latest.json");
    let raw = std::fs::read_to_string(&manifest_path).map_err(|_| {
        CoreError::new(
            CoreErrorCode::InvalidRequest,
            "the update directory has no latest.json",
        )
    })?;
    let mut manifest = parse_manifest(&raw)?;
    normalize_directory_urls(&mut manifest, &directory)?;

    let updater = app
        .updater_builder()
        .endpoints(vec![
            Url::parse(DIRECTORY_ENDPOINT).map_err(|_| internal_error())?
        ])
        .map_err(updater_error)?
        .build()
        .map_err(updater_error)?;
    updater.restore_update(manifest).map_err(updater_error)
}

/// Parses a static manifest. PowerShell 5 writes a BOM by default, and editors
/// do it too; a UTF-8 BOM is the only tolerated prefix and is not part of JSON.
fn parse_manifest(raw: &str) -> Result<serde_json::Value, CoreError> {
    let raw = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    serde_json::from_str(raw).map_err(|_| {
        CoreError::new(
            CoreErrorCode::InvalidRequest,
            "the update manifest is invalid",
        )
    })
}

/// Rewrites every `platforms.*.url` of a local manifest into an absolute file
/// URL under `directory`. Absolute URLs are rejected: a directory source must
/// not silently download from elsewhere.
fn normalize_directory_urls(
    manifest: &mut serde_json::Value,
    directory: &Path,
) -> Result<(), CoreError> {
    let Some(platforms) = manifest
        .get_mut("platforms")
        .and_then(serde_json::Value::as_object_mut)
    else {
        return Err(CoreError::new(
            CoreErrorCode::InvalidRequest,
            "the update manifest has no platforms",
        ));
    };
    if platforms.is_empty() {
        return Err(CoreError::new(
            CoreErrorCode::InvalidRequest,
            "the update manifest has no platforms",
        ));
    }
    for platform in platforms.values_mut() {
        let Some(url) = platform
            .get("url")
            .and_then(serde_json::Value::as_str)
            .map(str::to_owned)
        else {
            return Err(CoreError::new(
                CoreErrorCode::InvalidRequest,
                "the update manifest has no package URL",
            ));
        };
        let relative = Path::new(&url);
        if url.contains("://")
            || relative.is_absolute()
            || relative
                .components()
                .any(|component| matches!(component, Component::ParentDir))
        {
            return Err(CoreError::new(
                CoreErrorCode::InvalidRequest,
                "a local update source must reference files by relative name",
            ));
        }
        let absolute = directory.join(relative);
        let file_url = Url::from_file_path(&absolute).map_err(|()| {
            CoreError::new(
                CoreErrorCode::InvalidRequest,
                "the update package path is invalid",
            )
        })?;
        platform["url"] = serde_json::Value::String(file_url.to_string());
    }
    Ok(())
}

/// Absolute installer path of a directory update. The URL was produced by
/// [`normalize_directory_urls`], so it is a `file:` URL.
fn directory_artifact(update: &Update) -> Result<PathBuf, CoreError> {
    update.download_url.to_file_path().map_err(|()| {
        CoreError::new(
            CoreErrorCode::Internal,
            "the update package path is not local",
        )
    })
}

fn emit_progress(app: &AppHandle, downloaded: u64, total: Option<u64>) {
    let _ = UpdateProgressEvent { downloaded, total }.emit(app);
}

fn no_update_error() -> CoreError {
    CoreError::new(
        CoreErrorCode::InvalidRequest,
        "no newer release is available",
    )
}

fn internal_error() -> CoreError {
    CoreError::internal("the updater is not available")
}

/// Maps plugin errors to a safe user-facing category. The technical message
/// can contain a URL (and a signed URL may carry a token), so it is not copied
/// into the visible error or the log.
fn updater_error(error: UpdaterError) -> CoreError {
    use tauri_plugin_updater::Error as E;
    let (message, retryable) = match &error {
        E::Minisign(_)
        | E::SignatureUtf8(_)
        | E::SignedVersionMismatch { .. }
        | E::MissingSignedVersion => (
            "the update signature is invalid; nothing was installed",
            false,
        ),
        E::InsecureTransportProtocol => ("the update source must use https", false),
        E::TargetNotFound(_) | E::TargetsNotFound(_) => (
            "the update manifest has no package for this platform",
            false,
        ),
        E::UnsupportedArch | E::UnsupportedOs => {
            ("updates are not supported on this platform", false)
        }
        E::ReleaseNotFound | E::Reqwest(_) | E::Network(_) => {
            ("could not fetch the update manifest", true)
        }
        E::InvalidUpdaterFormat | E::BinaryNotFoundInArchive => {
            ("the update package has an unexpected format", false)
        }
        _ => ("the update could not be installed", true),
    };
    CoreError::new(CoreErrorCode::Internal, message).retryable(retryable)
}

/// Compares versions for the tests. The plugin makes the actual decision; this
/// helper exists so the update contract is testable without a network and never
/// accepts a downgrade.
#[cfg(test)]
pub fn is_newer(current: &str, announced: &str) -> Result<bool, String> {
    let current = Version::parse(current.trim_start_matches('v'))
        .map_err(|_| "the current version is not semver".to_owned())?;
    let announced = Version::parse(announced.trim_start_matches('v'))
        .map_err(|_| "the announced version is not semver".to_owned())?;
    Ok(announced > current)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn environment_overrides_the_setting_and_empty_values_are_ignored() {
        assert_eq!(
            source_from(Some("https://setting.example/latest.json"), None).as_deref(),
            Some("https://setting.example/latest.json")
        );
        assert_eq!(
            source_from(
                Some("https://setting.example/latest.json"),
                Some("  https://mirror.example/latest.json ")
            )
            .as_deref(),
            Some("https://mirror.example/latest.json")
        );
        assert_eq!(
            source_from(Some("https://setting.example/latest.json"), Some("  ")).as_deref(),
            Some("https://setting.example/latest.json")
        );
        assert_eq!(source_from(Some("  "), None), None);
        assert_eq!(source_from(None, None), None);
    }

    #[test]
    fn the_official_release_manifest_is_the_fallback() {
        let fallback = effective_source(None, None);
        assert_eq!(
            fallback,
            format!("https://github.com/{RELEASE_REPO}/releases/latest/download/latest.json")
        );
        assert!(matches!(
            resolve_source(&fallback),
            Ok(UpdateSource::Url(_))
        ));
        // owner/name, nothing that could escape the GitHub path.
        let mut parts = RELEASE_REPO.split('/');
        let (owner, name) = (parts.next(), parts.next());
        assert!(parts.next().is_none());
        for part in [owner, name] {
            let part = part.unwrap_or_default();
            assert!(!part.is_empty());
            assert!(part
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.'));
        }
        assert_eq!(
            effective_source(Some("  "), Some("https://mirror.example/latest.json")),
            "https://mirror.example/latest.json"
        );
        assert_eq!(
            effective_source(Some("https://setting.example/latest.json"), None),
            "https://setting.example/latest.json"
        );
    }

    #[test]
    fn https_urls_are_accepted_and_other_schemes_are_rejected() {
        let source =
            resolve_source("https://updates.example/rostalk/latest.json").expect("https source");
        assert!(matches!(source, UpdateSource::Url(_)));
        assert_eq!(
            source.describe(),
            "https://updates.example/rostalk/latest.json"
        );

        // A query string may carry a token; it is not shown in the UI.
        let source =
            resolve_source("https://updates.example/latest.json?token=secret").expect("source");
        assert!(!source.describe().contains("secret"));

        assert!(resolve_source("http://updates.example/latest.json").is_err());
        assert!(resolve_source("ftp://updates.example/latest.json").is_err());
        assert!(resolve_source("relative/dir").is_err());
        assert!(resolve_source("").is_err());
    }

    #[test]
    fn a_directory_source_is_canonical_and_keeps_only_its_files() {
        let dir = tempfile::tempdir().expect("tempdir");
        let source = resolve_source(dir.path().to_str().expect("utf-8")).expect("dir source");
        let UpdateSource::Directory(path) = source else {
            panic!("expected a directory source");
        };
        assert!(path.is_absolute());

        let mut manifest = serde_json::json!({
            "version": "0.2.0",
            "platforms": {
                "windows-x86_64": {
                    "url": "RosTalk_0.2.0_x64-setup.exe",
                    "signature": "sig"
                }
            }
        });
        normalize_directory_urls(&mut manifest, &path).expect("rewrite");
        let url = manifest["platforms"]["windows-x86_64"]["url"]
            .as_str()
            .expect("url");
        assert!(url.starts_with("file:"));
        assert!(url.ends_with("RosTalk_0.2.0_x64-setup.exe"));

        let mut escape = serde_json::json!({
            "version": "0.2.0",
            "platforms": {
                "windows-x86_64": {
                    "url": "../outside.exe",
                    "signature": "sig"
                }
            }
        });
        assert!(normalize_directory_urls(&mut escape, &path).is_err());

        let mut remote = serde_json::json!({
            "version": "0.2.0",
            "platforms": {
                "windows-x86_64": {
                    "url": "https://elsewhere.example/setup.exe",
                    "signature": "sig"
                }
            }
        });
        assert!(normalize_directory_urls(&mut remote, &path).is_err());
    }

    #[test]
    fn a_manifest_with_a_utf8_bom_is_accepted() {
        let manifest = parse_manifest("\u{feff}{\"version\":\"0.1.1\",\"platforms\":{}}")
            .expect("BOM is tolerated");
        assert_eq!(manifest["version"], "0.1.1");
        assert!(parse_manifest("{ not json").is_err());
    }

    #[test]
    fn the_automatic_check_runs_at_most_once_a_day() {
        let now = 1_800_000_000;
        // No record at all: never checked.
        assert!(needs_check(now, None));
        // A stamp in the future is broken (the clock moved back).
        assert!(needs_check(now, Some(now + 60)));
        // Fresh: skip.
        assert!(!needs_check(now, Some(now)));
        assert!(!needs_check(now, Some(now - CHECK_INTERVAL_SECONDS + 1)));
        // A day old or older: check again.
        assert!(needs_check(now, Some(now - CHECK_INTERVAL_SECONDS)));
        assert!(needs_check(now, Some(now - CHECK_INTERVAL_SECONDS - 60)));
    }

    #[test]
    fn only_a_json_true_makes_a_release_mandatory() {
        assert!(manifest_mandatory(
            &serde_json::json!({ "mandatory": true })
        ));
        assert!(!manifest_mandatory(
            &serde_json::json!({ "mandatory": false })
        ));
        // A manifest written before P40 has no flag at all.
        assert!(!manifest_mandatory(
            &serde_json::json!({ "version": "0.6.0" })
        ));
        // Anything but a boolean is not a requirement.
        assert!(!manifest_mandatory(
            &serde_json::json!({ "mandatory": "true" })
        ));
        assert!(!manifest_mandatory(&serde_json::json!({ "mandatory": 1 })));
        assert!(!manifest_mandatory(
            &serde_json::json!({ "mandatory": null })
        ));
        assert!(!manifest_mandatory(&serde_json::json!(null)));
    }

    #[test]
    fn a_mandatory_release_is_recorded_and_every_other_answer_clears_it() {
        let now = 1_800_000_000;
        let info = |version: &str, mandatory: bool| UpdateInfo {
            current_version: "0.5.0".to_owned(),
            version: version.to_owned(),
            notes: None,
            date: None,
            mandatory,
            source: "https://updates.example/latest.json".to_owned(),
        };

        let pending = pending_after(now, Some(&info("0.6.0", true))).expect("recorded");
        assert_eq!(pending.version, "0.6.0");
        assert_eq!(pending.seen_at, now);

        // Optional release, or a source that offers nothing: nothing blocks.
        assert_eq!(pending_after(now, Some(&info("0.6.0", false))), None);
        assert_eq!(pending_after(now, None), None);

        // The plugin never offers an equal or older version, so a mandatory
        // flag on one cannot create a record.
        assert!(!is_newer("0.6.0", "0.6.0").expect("same version"));
        assert!(!is_newer("0.6.0", "0.5.9").expect("older version"));
    }

    #[test]
    fn a_pending_record_for_the_running_version_is_not_a_requirement() {
        let record = |version: &str| PendingMandatory {
            version: version.to_owned(),
            seen_at: 1_800_000_000,
        };

        // The installer restarts the client before the record is cleared; the
        // new version must not ask about itself (P40).
        assert!(pending_is_installed("0.6.0", &record("0.6.0")));
        assert!(pending_is_installed("v0.6.0", &record("0.6.0")));
        assert!(pending_is_installed("0.6.0", &record(" v0.6.0 ")));
        assert!(!pending_is_installed("0.5.0", &record("0.6.0")));
        assert!(!pending_is_installed("0.6.1", &record("0.6.0")));
    }

    #[test]
    fn a_pending_mandatory_release_expires_after_seven_days() {
        let now = 1_800_000_000;
        let record = |seen_at: u64| PendingMandatory {
            version: "0.6.0".to_owned(),
            seen_at,
        };

        assert!(pending_is_fresh(now, &record(now)));
        assert!(pending_is_fresh(
            now,
            &record(now - PENDING_MANDATORY_TTL_SECONDS + 1)
        ));
        assert!(!pending_is_fresh(
            now,
            &record(now - PENDING_MANDATORY_TTL_SECONDS)
        ));
        assert!(!pending_is_fresh(
            now,
            &record(now - PENDING_MANDATORY_TTL_SECONDS - 60)
        ));
        // The clock moved back: the requirement is kept, not dropped.
        assert!(pending_is_fresh(now, &record(now + 60)));

        assert_eq!(fresh_pending(now, Some(record(now))), Some(record(now)));
        assert_eq!(
            fresh_pending(now, Some(record(now - PENDING_MANDATORY_TTL_SECONDS))),
            None
        );
        assert_eq!(fresh_pending(now, None), None);
    }

    #[test]
    fn a_pending_mandatory_release_bypasses_the_daily_throttle() {
        let now = 1_800_000_000;
        let fresh = PendingMandatory {
            version: "0.6.0".to_owned(),
            seen_at: now,
        };
        let expired = PendingMandatory {
            version: "0.6.0".to_owned(),
            seen_at: now - PENDING_MANDATORY_TTL_SECONDS,
        };

        // A check a minute ago: normally throttled, but a fresh mandatory
        // release is checked on every launch.
        assert!(!needs_check(now, Some(now - 60)));
        assert!(check_allowed(now, Some(now - 60), Some(&fresh)));
        // Without a record, or with an expired one, the daily rule stands.
        assert!(!check_allowed(now, Some(now - 60), None));
        assert!(!check_allowed(now, Some(now - 60), Some(&expired)));
        // A check that never happened still runs.
        assert!(check_allowed(now, None, None));
    }

    #[test]
    fn a_bad_signature_reports_that_nothing_was_installed() {
        let error = updater_error(UpdaterError::SignedVersionMismatch {
            signed: "0.4.0".to_owned(),
            announced: "0.5.0".to_owned(),
        });
        // The manifest announced a different version than the package was
        // signed for; the installer never ran (ADR 0019).
        assert_eq!(
            error.message,
            "the update signature is invalid; nothing was installed"
        );
        assert!(!error.retryable);
    }

    #[test]
    fn only_strictly_newer_versions_are_offered() {
        assert!(is_newer("0.1.0", "0.1.1").expect("newer"));
        assert!(is_newer("v0.1.0", "0.2.0").expect("newer"));
        assert!(!is_newer("0.1.0", "0.1.0").expect("same"));
        assert!(!is_newer("0.2.0", "0.1.9").expect("older"));
        assert!(is_newer("0.1.0", "not-a-version").is_err());
    }
}
