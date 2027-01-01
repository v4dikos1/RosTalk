import type { MessageView } from "@/core/api";

import { findMessages } from "./chatFind";

function message(id: number, body: string): MessageView {
  return {
    id, body, channelId: 1, senderId: 2, senderNickname: "Anya", recipientId: 0,
    createdAtUnixMs: 1, editedAtUnixMs: 0, mentionUserIds: [], attachments: [],
  };
}

describe("findMessages", () => {
  it("treats a blank query as empty and keeps one stop per matching message", () => {
    const messages = Array.from({ length: 400 }, (_, i) => message(i, "One one"));
    expect(findMessages(messages, "   ").size).toBe(0);
    expect([...findMessages(messages, " ONE ").keys()]).toEqual(messages.map((m) => m.id));
  });

  it("preserves original offsets around emoji and literal punctuation", () => {
    const body = "İ 🐈 **Чат** [a+b]?";
    const hits = findMessages([message(3, body)], "🐈 **чат** [a+b]?");
    const hit = hits.get(3)!;
    expect(hit.text.slice(hit.start, hit.end)).toBe("🐈 **Чат** [a+b]?");
    expect(findMessages([message(3, body)], ".*").size).toBe(0);
  });

  it("matches names on grouped rows and attachments even without a body", () => {
    const row = message(2, "");
    row.attachments = [{
      id: 1, fileName: "Март.zip", contentType: "application/zip",
      sizeBytes: 15, width: 0, height: 0, image: false,
    }];
    expect(findMessages([row], "anya").get(2)?.field).toBe("sender");
    expect(findMessages([row], "март").get(2)?.field).toBe("file");
  });
});
