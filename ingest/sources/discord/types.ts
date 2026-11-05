// Subset of the Discord REST message object we read.
// https://discord.com/developers/docs/resources/message#message-object

export interface DiscordEmbed {
  title?: string;
  description?: string;
  url?: string;
  timestamp?: string;
  author?: { name?: string; url?: string };
  fields?: { name: string; value: string; inline?: boolean }[];
  footer?: { text?: string };
}

export interface DiscordMessage {
  id: string;
  channel_id: string;
  content: string;
  timestamp: string;
  edited_timestamp?: string | null;
  author?: { id: string; username: string; bot?: boolean };
  embeds?: DiscordEmbed[];
  /** Present on crossposts from a followed announcement channel; points at the original. */
  message_reference?: { message_id?: string; channel_id?: string; guild_id?: string };
  flags?: number;
  type?: number;
}
