import type { ChatMessageInput, ChatStore, EnsureParticipantInput } from "@dp/contracts";
import type { DbClient } from "./client.js";

/**
 * Postgres-backed chat transcript persistence (Brief v2). Writes run on the trusted
 * service connection (owner) with an explicit participant_id; the firewall (RLS + no
 * employer grant) governs who can READ chat_transcripts.
 */
export class PgChatRepo implements ChatStore {
  constructor(private readonly db: DbClient) {}

  /** Get-or-create the participant for this employee (one per auth_user_id). */
  async ensureParticipant({ tenantId, authUserId }: EnsureParticipantInput): Promise<{ participantId: string }> {
    const res = await this.db.query<{ id: string }>(
      `insert into participants (tenant_id, auth_user_id, age_band, target, monitoring_status)
       values ($1, $2, 'unknown', 'mci', 'baseline')
       on conflict (auth_user_id) where auth_user_id is not null
       do update set tenant_id = excluded.tenant_id
       returning id`,
      [tenantId, authUserId],
    );
    return { participantId: res.rows[0]!.id };
  }

  async appendMessages(
    participantId: string,
    conversationId: string,
    messages: ChatMessageInput[],
  ): Promise<void> {
    for (const m of messages) {
      await this.db.query(
        `insert into chat_transcripts (participant_id, conversation_id, role, content)
         values ($1, $2, $3, $4)`,
        [participantId, conversationId, m.role, m.content],
      );
    }
  }

  async getTranscriptText(participantId: string): Promise<string> {
    const res = await this.db.query<{ content: string }>(
      `select content from chat_transcripts
        where participant_id = $1 and role = 'user' order by created_at`,
      [participantId],
    );
    return res.rows.map((r) => r.content).join(" ");
  }
}
