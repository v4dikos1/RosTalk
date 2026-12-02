import { useTranslation } from "react-i18next";

import {
  SettingRow,
  SectionTitle,
  SettingsGroups,
} from "@/components/settings/SettingsPrimitives";
import { Segmented } from "@/components/ui/segmented";
import { Switch } from "@/components/ui/switch";
import type { NotificationScope } from "@/core/api";
import { useSettingsStore } from "@/store/settingsStore";

/**
 * Toast notifications of chat messages (stage P39, ADR 0052).
 *
 * The core shows the Windows toast, not the page, so these values are written
 * to the settings file and applied by the core at once. The section controls
 * only what the core may show: the master switch, the scope and whether the
 * message body goes into the toast. The in-app notices and the chat cues are
 * separate and keep their own rules.
 */
export function NotificationsSection() {
  const { t } = useTranslation();
  const settings = useSettingsStore((store) => store.settings);
  const update = useSettingsStore((store) => store.update);

  if (!settings) {
    return null;
  }
  const notifications = settings.notifications;

  return (
    <SettingsGroups className="max-w-[620px]">
      <div>
        <SectionTitle>{t("settings.notifications.title")}</SectionTitle>
        <SettingRow
          label={t("settings.notifications.enabled")}
          hint={t("settings.notifications.enabledHint")}
        >
          <Switch
            checked={notifications.enabled}
            onCheckedChange={(enabled) =>
              void update({ notifications: { enabled } })
            }
            aria-label={t("settings.notifications.enabled")}
            data-testid="settings-notifications-enabled"
          />
        </SettingRow>
        {notifications.enabled ? null : (
          <p
            className="-mt-1 mb-2 px-1 text-[12px] text-muted"
            data-testid="settings-notifications-off-note"
          >
            {t("settings.notifications.offNote")}
          </p>
        )}
        <SettingRow
          label={t("settings.notifications.scope")}
          hint={t("settings.notifications.scopeHint")}
        >
          <Segmented<NotificationScope>
            value={notifications.scope}
            onChange={(scope) => void update({ notifications: { scope } })}
            label={t("settings.notifications.scope")}
            options={[
              {
                value: "directAndMentions",
                label: t("settings.notifications.scopeDirect"),
              },
              { value: "all", label: t("settings.notifications.scopeAll") },
            ]}
          />
        </SettingRow>
        <SettingRow
          label={t("settings.notifications.showText")}
          hint={t("settings.notifications.showTextHint")}
        >
          <Switch
            checked={notifications.showText}
            onCheckedChange={(showText) =>
              void update({ notifications: { showText } })
            }
            aria-label={t("settings.notifications.showText")}
            data-testid="settings-notifications-show-text"
          />
        </SettingRow>
      </div>

      <div>
        <SectionTitle>{t("settings.notifications.dndTitle")}</SectionTitle>
        <p className="text-[12px] text-muted" data-testid="settings-notifications-dnd">
          {t("settings.notifications.dndHint")}
        </p>
      </div>
    </SettingsGroups>
  );
}
