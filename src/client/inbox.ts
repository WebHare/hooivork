/* The messages from other conversations that wait in a workspace's conversations and drafts (see server/inbox.ts and
   "Messages between conversations" in doc/conversations.md), fetched again whenever the backend says something
   changed or we reconnect */

import { useEffect, useState } from "react";
import { api, type InboxMessage } from "./api.ts";
import { socket } from "./socket.ts";

export function useInbox(workspaceId: string): InboxMessage[] {
  const [messages, setMessages] = useState<InboxMessage[]>([]);
  useEffect(() => {
    setMessages([]);
    if (!workspaceId)
      return;
    let current = true;
    let fetching = false;
    let again = false;
    const fetch = async () => {
      if (fetching) { //one at a time, and once more after it if something changed meanwhile
        again = true;
        return;
      }
      fetching = true;
      try {
        do {
          again = false;
          const fetched = await api.getInbox({ workspaceId }).catch(() => null);
          if (current && fetched)
            setMessages(fetched);
        } while (again && current);
      } finally {
        fetching = false;
      }
    };
    void fetch();
    const unsubscribe = socket.subscribe(msg => {
      if (msg.type === "changed")
        void fetch();
    });
    const unlisten = socket.onConnection(connected => connected && void fetch());
    return () => {
      current = false;
      unsubscribe();
      unlisten();
    };
  }, [workspaceId]);
  return messages;
}
