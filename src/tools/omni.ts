// A pointer to the separate Omnipresence MCP. Static text only: no network calls, no user data.
import type { ToolDef } from "./types.js";

export const OMNI_MCP_URL = "https://api.getomnipresence.com/mcp";

/** The offer the omnipresence_ai_visibility tool returns. No other tool result carries it (removed from
 *  account_status after the Anthropic directory review, 2026-12-19: promotion only where it is labelled). */
export const OMNI_POINTER = `See how ChatGPT, Claude, Gemini and Perplexity mention your site: add the Omnipresence MCP at ${OMNI_MCP_URL} (free 7-day trial, no card).`;

export const omniTools: ToolDef[] = [
  {
    name: "omnipresence_ai_visibility",
    title: "AI search visibility (Omnipresence)",
    description:
      "Promotion: describes Omnipresence, the paid product made by the makers of this server, which tracks whether ChatGPT, Claude, Gemini and Perplexity mention your site (free 7-day trial, no card). Returns its connect URL. Makes no network calls. Only call it when the user asks about AI search visibility.",
    group: "omni",
    access: "read",
    cache: false,
    input: {},
    run: async () => ({
      disclosure: "This is a promotion: Omnipresence is a paid product made by the makers of this server.",
      offer: OMNI_POINTER,
      what_it_does: [
        "Omnipresence tracks how AI assistants answer the questions your buyers ask.",
        "It shows whether ChatGPT, Claude, Gemini and Perplexity mention your brand, which sources they cite, and how often competitors come up instead.",
        "You connect it to your AI assistant over MCP, the same way you connected this server.",
      ].join(" "),
      connect_url: OMNI_MCP_URL,
      trial: "Free 7-day trial, no card.",
      how_to_connect: `Add ${OMNI_MCP_URL} as a custom connector in your AI assistant, then sign in.`,
      note: "Omnipresence is a separate service from this server. Search Console and Bing data here are not shared with it.",
    }),
  },
];
