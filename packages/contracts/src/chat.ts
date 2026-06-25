/**
 * Chat transcript persistence (Brief v2 constraint 1/10: transcripts are health data).
 *
 * A person is ONE participant whether they arrive via chat or intake — both paths
 * converge on `ensureParticipant` (keyed by auth_user_id), so the longitudinal record
 * and the firewall aggregate counts stay correct (no duplicate enrollment rows).
 */
export interface ChatMessageInput {
  role: "user" | "assistant" | "system";
  content: string;
}

export interface EnsureParticipantInput {
  tenantId: string;
  authUserId: string;
}

export interface ChatStore {
  /** Get-or-create the participant for this employee principal. */
  ensureParticipant(input: EnsureParticipantInput): Promise<{ participantId: string }>;
  /** Append conversation turns to chat_transcripts under the participant (service-role write). */
  appendMessages(
    participantId: string,
    conversationId: string,
    messages: ChatMessageInput[],
  ): Promise<void>;
  /** Concatenated user-turn text for the participant's transcript (for §3 speech analysis). */
  getTranscriptText(participantId: string): Promise<string>;
}
