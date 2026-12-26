import { MicOff, Radio, Video } from "lucide-react";
import { memo } from "react";
import { useTranslation } from "react-i18next";

import { UserAvatar } from "@/components/common/UserAvatar";
import type { CoreState, VoiceLevels } from "@/core/api";
import { useAppStore } from "@/store/appStore";
import { voiceLevelForUser } from "@/store/voiceStore";
import "./air.css";

// Continuous ridge lines, drawn once. Mirrored peaks would read as a repeating tile.
const forest = Array.from({ length: 87 }, (_, i) => {
  const x = i * 6;
  const h = 6 + ((i * 47) % 19);
  const y = Math.round(144 - 20 * Math.sin(i / 11) - 16 * Math.cos(i / 6) - i * 0.24);
  return `M${x} ${y - h}l-3 ${h * 0.48}h2l-5 ${h * 0.52}h4v58h4v-58h4l-5 -${h * 0.52}h2Z`;
}).join("");

const Ridge = memo(function Ridge() {
  return <svg viewBox="0 0 500 156" preserveAspectRatio="xMaxYMid slice" aria-hidden="true" className="air-ridge">
    <defs>
      <linearGradient id="air-sky" x2="0" y2="1">
        <stop stopColor="#213652" /><stop offset=".52" stopColor="#986b79" /><stop offset=".9" stopColor="#f6ae71" />
      </linearGradient>
      <linearGradient id="air-mist">
        <stop stopColor="var(--air-base)" /><stop offset=".74" stopColor="var(--air-base)" stopOpacity="0" />
      </linearGradient>
      <pattern id="air-stars" width="149" height="63" patternUnits="userSpaceOnUse">
        <path fill="#fff1cb" d="M18 20h1v1h-1zM100 42h1v1h-1zM66 13h1v1h-1zM132 26h1v1h-1zM48 38h1v1h-1zM80 49h1v1h-1z" />
        <path d="M110 7v5m-2.5-2.5h5" stroke="#ffecd4" strokeWidth=".8" />
      </pattern>
    </defs>
    <path fill="url(#air-sky)" d="M0 0H500V156H0z" />
    <path fill="url(#air-stars)" d="M0 0H500V80H0z" />
    <circle cx="348" cy="71" r="55" fill="#ffa672" opacity=".1" />
    <circle cx="348" cy="71" r="38" fill="#ffa672" opacity=".21" />
    <circle cx="348" cy="71" r="29" fill="#ffe4a8" />
    <path stroke="#edaf8b" strokeWidth="1.4" d="M263 70h74m-32 4h51m4-14h31m-78 22h76" />
    <path fill="#705876" d="M0 98L194 51l45 24 23-6 35 19 35-6 15 4 45-16 12 5 65-22 31 7v96H0z" />
    <path fill="#384460" d="M0 106l122-33 32 10 42-9 53 21 17-4 52 19 61-16 24-6 17 4 54-26 26 8v82H0z" />
    <path fill="#222f46" d="M0 128l164-36 63 15 26-4 15 8 66 12 65-18 55-18 46 7v62H0z" />
    <g stroke="#18243a" fill="none" strokeWidth="1.6">
      <path d="M405 111l10-68 10 68m-18-14 15-13-11-11 7-8-5-9m9 41-14-13 11-11-7-8 5-9m-2-12V26m-6 24h12m-15 12h18m-21 12h24" />
      <path d="M370 115l45-72 43 57" strokeWidth=".6" />
    </g>
    <g fill="none" stroke="#ffdfbb" strokeWidth="1.3" strokeLinecap="round">
      <path d="M409 20a9 9 0 0 0 0 12m12-12a9 9 0 0 1 0 12M405 16a14 14 0 0 0 0 20m20-20a14 14 0 0 1 0 20" />
      <circle cx="415" cy="26" r="2" fill="#ff9878" />
    </g>
    <path d={forest} fill="#111e30" />
    <path fill="#111e30" d="M0 126Q100 100 208 139T500 106V156H0Z" />
    <path fill="url(#air-mist)" d="M0 0H500V156H0z" />
  </svg>;
});

export function AirBand({ channelId, state, speaking, levels }: {
  channelId: number; state: CoreState; speaking: ReadonlySet<number>; levels: VoiceLevels | null;
}) {
  const { t } = useTranslation();
  const openUserMenu = useAppStore((s) => s.openUserMenu);
  const people = state.users.filter((user) => user.channelId === channelId);
  return <section className="air-band" data-testid="air-band" aria-label={t("streams.air")}>
    <Ridge />
    <div className="air-scale"><Radio size={15} aria-hidden />{t("streams.air")}<span />{String(people.length).padStart(2, "0")}</div>
    <div className="air-people">
      {people.map((user) => {
        const db = user.id === state.selfUserId ? levels?.selfLevelDb : voiceLevelForUser(levels, user.id)?.levelDb;
        const muted = user.voice.selfMuted || user.voice.serverMuted;
        const live = speaking.has(user.id) && !muted;
        const power = live ? Math.max(.08, Math.min(1, ((db ?? -36) + 60) / 60)) : 0;
        return <button type="button" key={user.id} className="air-person" data-speaking={live} title={user.nickname}
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            openUserMenu(user.id, rect.left, rect.bottom);
          }}>
          <UserAvatar name={user.nickname} userId={user.id} serverId={state.server?.id} avatarHash={user.avatarHash} size="md" />
          <span>{user.nickname}</span>
          {muted ? <MicOff aria-hidden size={13} /> : user.streaming ? <Video aria-hidden size={14} /> : null}
          <span className="air-meter" aria-hidden><i style={{ transform: `scaleX(${power})` }} /></span>
        </button>;
      })}
    </div>
  </section>;
}
