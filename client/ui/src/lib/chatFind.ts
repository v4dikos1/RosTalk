import type { MessageView } from "@/core/api";

export interface ChatMatch {
  field: "body" | "sender" | "file";
  text: string;
  start: number;
  end: number;
}

/** One stop per loaded message. Keep the original offsets even for Unicode
 * case pairs and treat punctuation, markup and links as literal input. */
export function findMessages(messages: readonly MessageView[], query: string) {
  const hits = new Map<number, ChatMatch>();
  const term = query.trim();
  if (!term) return hits;
  const literal = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
  function match(id: number, field: ChatMatch["field"], text: string) {
    const result = literal.exec(text);
    if (!result) return false;
    hits.set(id, { field, text, start: result.index, end: result.index + result[0].length });
    return true;
  }
  for (const message of messages) {
    if (match(message.id, "body", message.body)) continue;
    if (match(message.id, "sender", message.senderNickname)) continue;
    for (const file of message.attachments) {
      if (match(message.id, "file", file.fileName)) break;
    }
  }
  return hits;
}
