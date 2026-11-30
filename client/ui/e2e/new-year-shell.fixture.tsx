import { createRoot } from "react-dom/client";
import { coreApi } from "@/core";
import { MembersPane } from "@/features/main/MembersPane";
import { i18n } from "@/i18n";
import { FakeServer, makeState, PROXY } from "@/features/new-year/server.fixture";
import "@/index.css";
import { fixtureSettings, fixtureState } from "@/mock/fixtures";
import { PluginHost } from "@/plugins/new-year/PluginHost";
import { write } from "@/plugins/new-year/support";
import { useAppStore } from "@/store/appStore";
import { useChatStore } from "@/store/chatStore";
import { useCoreStore } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";

async function mount() {
  await i18n.changeLanguage("en");
  const promo = new URLSearchParams(window.location.search).has("promo");
  const auto = new URLSearchParams(window.location.search).has("auto");
  const boundary = new URLSearchParams(window.location.search).has("boundary");
  const proxy = boundary ? PROXY : { baseUrl: "http://127.0.0.1:17888", token: "test" };
  const state = structuredClone(fixtureState);
  state.server!.id = "shell-focus";
  const self = state.users.find((user) => user.id === state.selfUserId)!;
  if (!auto) write(`rostalk.newYear.open:${state.server!.id}:${self.id}:${self.connectedAtUnixMs}:${proxy.baseUrl}`, "1");
  useCoreStore.setState({ state });
  useChatStore.setState({ proxy });
  useSettingsStore.setState({ settings: { ...fixtureSettings, plugins: { newYear: promo ? "absent" : "enabled" } }, persistedNewYear: promo ? "absent" : "enabled" });
  useAppStore.setState({ newYearTarget: null });
  coreApi.chatProxy = async () => proxy;
  if (boundary) {
    const endTimes = [60_000, 120_000, 180_000];
    const phases = ["upcoming", "active", "gallery", "closed"] as const;
    const start = Date.now();
    const server = new FakeServer(makeState({ layout: { version: 1, background: "dusk", placements: [
      { itemId: "ball-red", x: 500, y: 600, scale: 100, rotation: 0 },
    ] }, inventory: [{ itemId: "ball-red", qty: 1 }] }));
    window.fetch = async (input, init) => {
      const elapsed = Date.now() - start + Number(document.body.dataset.serverClockOffsetMs ?? 0);
      const index = endTimes.findIndex((end) => elapsed < end);
      const phase = index < 0 ? "closed" : phases[index]!;
      if (String(input).endsWith("/support")) {
        const count = Number(document.body.dataset.supportReads ?? 0);
        document.body.dataset.supportReads = String(count + 1);
        return new Response(JSON.stringify({ apiVersion: 1, season: "2026-12", phase, phaseEndsInMs: index < 0 ? 0 : endTimes[index]! - elapsed }));
      }
      server.state.phase = phase;
      return server.fetch(input, init);
    };
  } else {
    window.fetch = async (url) => new Response(JSON.stringify(String(url).endsWith("/support") ? { apiVersion: 1, season: "2026-12", phase: "active" } : { tree: { growthDays: 1, background: "dusk", placements: [] } }));
  }
  const channel = state.channels.find((entry) => entry.id === 3)!;
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  root.render(<><MembersPane channel={channel} users={state.users} members={state.members} channels={state.channels} roles={state.roles} selfUserId={state.selfUserId} speakingUserIds={new Set()} serverId={state.server!.id} connected onClose={() => {}} onUserMenu={() => {}} onOpenProfile={() => {}} /><PluginHost /></>);
}
void mount();
