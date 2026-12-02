//! Windows toast delivery for chat messages (stage P39, ADR 0052).
//!
//! The core decides what to show (see `rostalk-core::notify`); this module owns
//! the platform side and the timer. A toast must arrive while the window is in
//! the tray or the WebView is destroyed by economy mode, so the timer lives in
//! the shell and does not depend on a page.
//!
//! The timer runs only while the batcher has a queued message: a chat without
//! traffic costs no wakeup.

use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use rostalk_core::{
    ChatTarget, LocalePreference, MessageView, NotificationBatcher, NotificationContext,
    NotificationSettings, Toast,
};
use tauri::Manager as _;
use tauri_plugin_notification::NotificationExt as _;

/// How often the pending queue is checked while it is not empty.
const POLL_INTERVAL: Duration = Duration::from_millis(500);

/// Shell-side owner of the notification batcher.
///
/// Managed by Tauri; `ipc::emit_core_event` feeds it every created message and
/// the window events keep the focus flag current.
pub struct NotificationService {
    app: tauri::AppHandle,
    inner: Mutex<Inner>,
}

struct Inner {
    batcher: NotificationBatcher,
    /// True while the polling task runs, so a burst starts only one task.
    polling: bool,
}

impl NotificationService {
    #[must_use]
    pub fn new(app: tauri::AppHandle) -> Self {
        Self {
            app,
            inner: Mutex::new(Inner {
                batcher: NotificationBatcher::new(),
                polling: false,
            }),
        }
    }

    /// Applies the persisted notification settings and the toast language.
    pub fn set_settings(&self, settings: NotificationSettings, locale: LocalePreference) {
        self.lock().batcher.set_settings(settings, locale);
    }

    /// Records whether the main window has input focus.
    pub fn set_focused(&self, focused: bool) {
        self.lock().batcher.set_focused(focused);
    }

    /// Records the conversation the UI currently shows.
    pub fn set_active(&self, target: Option<ChatTarget>) {
        self.lock().batcher.set_active(target);
    }

    /// Drops queued messages and rate limits; used when the server changes.
    pub fn reset(&self) {
        self.lock().batcher.reset();
    }

    /// Offers one created message to the batcher.
    pub fn notify(&self, message: &MessageView, self_user_id: u64, conversation_name: &str) {
        let pending = {
            let mut inner = self.lock();
            inner.batcher.push(
                Instant::now(),
                message,
                &NotificationContext {
                    self_user_id,
                    conversation_name,
                },
            );
            inner.batcher.has_pending()
        };
        if pending {
            self.schedule();
        }
    }

    /// Starts the polling task unless it is already running.
    fn schedule(&self) {
        {
            let mut inner = self.lock();
            if inner.polling || !inner.batcher.has_pending() {
                return;
            }
            inner.polling = true;
        }
        let app = self.app.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(POLL_INTERVAL).await;
                let Some(service) = app.try_state::<NotificationService>() else {
                    break;
                };
                // The final check (`enabled`, scope, `show_text`) runs inside
                // `poll`, and the toast is handed to Windows before the lock is
                // released. A settings save takes the same lock, so it cannot
                // land between "the batch is allowed" and the platform call.
                // Once `show` returns, the toast belongs to Windows and cannot
                // be recalled; that call is the hard boundary, and no text has
                // left the process before it.
                let idle = {
                    let mut inner = service.lock();
                    let toasts = inner.batcher.poll(Instant::now());
                    let idle = toasts.is_empty() && !inner.batcher.has_pending();
                    if idle {
                        inner.polling = false;
                    }
                    for toast in toasts {
                        show(&app, toast);
                    }
                    idle
                };
                if idle {
                    break;
                }
            }
        });
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Hands one toast to the platform.
///
/// Neither the title nor the body is logged: both may contain a nickname and a
/// message body.
fn show(app: &tauri::AppHandle, toast: Toast) {
    if let Err(error) = app
        .notification()
        .builder()
        .title(toast.title)
        .body(toast.body)
        .show()
    {
        log::warn!("failed to show a chat notification: {error}");
    }
}
