import { api } from "../api";
import { supabase } from "../supabase";
import { createChatSession } from "./chat-session";

/** The one Ask conversation for this tab. It outlives the sheet, which unmounts on close. */
export const chatSession = createChatSession({
  postChat: (args, signal) => api.postChat({ ...args, signal }),
  getChat: (args) => api.getChat(args),
  deleteChat: (args) => api.deleteChat(args),
  isOffline: () => typeof navigator !== "undefined" && navigator.onLine === false,
});

// The conversation is personal: drop it on sign-out, and when a different
// user signs in. Supabase also emits SIGNED_IN for the session already in use
// (on tab refocus), which `claim` ignores because the user id is unchanged.
supabase?.auth.onAuthStateChange((event, session) => {
  if (event === "SIGNED_OUT") chatSession.reset(null);
  else if (event === "SIGNED_IN") chatSession.claim(session?.user.id ?? null);
});
