import {
  AtSign,
  ChevronDown,
  Hash,
  MessageCircle,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import {
  SettingRow,
  SectionTitle,
  SettingsGroups,
} from "@/components/settings/SettingsPrimitives";
import { Segmented } from "@/components/ui/segmented";
import { Switch } from "@/components/ui/switch";
import type { NotificationScope } from "@/core/api";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/store/settingsStore";

interface PreviewExample {
  id: "direct" | "mention" | "channel";
  icon: LucideIcon;
  label: string;
  allowed: boolean;
  title: string;
  body: string;
}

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
  const [previewOpen, setPreviewOpen] = useState(false);

  if (!settings) {
    return null;
  }
  const notifications = settings.notifications;
  const peer = t("settings.notifications.previewDemoPeer");
  const demoChannel = t("settings.notifications.previewDemoChannel");
  const demoText = t("settings.notifications.previewDemoText");
  const channelBody = t("settings.notifications.previewDemoChannelBody", {
    name: peer,
    text: demoText,
  });
  const examples: PreviewExample[] = [
    {
      id: "direct",
      icon: MessageCircle,
      label: t("settings.notifications.previewExampleDirect"),
      allowed: notifications.enabled,
      title: peer,
      body: demoText,
    },
    {
      id: "mention",
      icon: AtSign,
      label: t("settings.notifications.previewExampleMention"),
      allowed: notifications.enabled,
      title: demoChannel,
      body: channelBody,
    },
    {
      id: "channel",
      icon: Hash,
      label: t("settings.notifications.previewExampleChannel"),
      allowed: notifications.enabled && notifications.scope === "all",
      title: demoChannel,
      body: channelBody,
    },
  ];
  const summary = t("settings.notifications.previewSummary", {
    state: notifications.enabled
      ? t("settings.notifications.previewOn")
      : t("settings.notifications.previewOff"),
    scope:
      notifications.scope === "all"
        ? t("settings.notifications.scopeAll")
        : t("settings.notifications.scopeDirect"),
    text: notifications.showText
      ? t("settings.notifications.previewTextShown")
      : t("settings.notifications.previewTextHidden"),
  });

  return (
    <SettingsGroups className="max-w-[620px]">
      <div>
        <SectionTitle>{t("settings.notifications.title")}</SectionTitle>
        <SettingRow
          label={t("settings.notifications.enabled")}
          hint={t("settings.notifications.enabledHint")}
          settingId="notifications.enabled"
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
          settingId="notifications.scope"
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
          settingId="notifications.showText"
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
        <SectionTitle>{t("settings.notifications.previewTitle")}</SectionTitle>
        <p className="text-[12px] text-muted">
          {t("settings.notifications.previewHint")}
        </p>
        <button
          type="button"
          aria-expanded={previewOpen}
          aria-controls="notifications-preview"
          data-testid="notifications-preview-toggle"
          onClick={() => setPreviewOpen((open) => !open)}
          className="mt-2 inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-raised px-2.5 text-[12px] font-medium text-foreground transition-colors duration-150 hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          {previewOpen
            ? t("settings.notifications.previewHide")
            : t("settings.notifications.previewShow")}
          <ChevronDown
            className={cn(
              "size-3.5 text-muted transition-transform duration-150",
              previewOpen && "rotate-180",
            )}
            aria-hidden
          />
        </button>
        {previewOpen ? (
          <div
            id="notifications-preview"
            data-testid="notifications-preview"
            className="mt-2 rounded-md border border-border bg-raised p-3"
          >
            <p
              data-testid="notifications-preview-summary"
              className="text-[12px] font-medium text-foreground"
            >
              {summary}
            </p>
            <ul className="mt-2 divide-y divide-border">
              {examples.map((example) => {
                const Icon = example.icon;
                return (
                  <li
                    key={example.id}
                    data-testid={`notifications-preview-example-${example.id}`}
                    data-outcome={
                      example.allowed
                        ? notifications.showText
                          ? "banner-with-text"
                          : "banner-title-only"
                        : "no-banner"
                    }
                    className="flex items-center gap-2 py-1.5"
                  >
                    <Icon
                      className="size-3.5 shrink-0 text-faint"
                      aria-hidden
                    />
                    <span className="min-w-0 flex-1 text-[12px] text-foreground">
                      {example.label}
                    </span>
                    {example.allowed ? (
                      <span className="w-[210px] shrink-0 rounded-sm border border-border bg-surface px-2 py-1">
                        <span className="block truncate text-[11px] font-semibold text-foreground">
                          {example.title}
                        </span>
                        {notifications.showText ? (
                          <span className="block truncate text-[10px] text-muted">
                            {example.body}
                          </span>
                        ) : null}
                      </span>
                    ) : (
                      <span className="w-[210px] shrink-0 text-[11px] text-faint">
                        {t("settings.notifications.previewNoBanner")}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
            <p className="mt-2 text-[11px] text-muted">
              {t("settings.notifications.previewNote")}
            </p>
          </div>
        ) : null}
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
