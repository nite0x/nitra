export interface ApprovalChoice { id: string; label: string; description?: string; accepts: boolean }
export interface ElicitationField {
  name: string; title: string; description?: string; type: string; required: boolean;
  options?: {value: string; label: string}[]; default?: unknown; format?: string;
  minimum?: number; maximum?: number; min_length?: number; max_length?: number;
}
export interface Elicitation {
  mode: string; server_name: string; url?: string; fields?: ElicitationField[];
  json_fallback?: boolean; schema?: unknown; error?: string;
}

export interface Question { id: string; header: string; question: string; isOther?: boolean; isSecret?: boolean; options?: {label: string; description: string}[] }
export interface Approval { redacted?: boolean; id: string; title: string; details: string; kind: string; can_accept: boolean; questions?: Question[]; choices?: ApprovalChoice[]; elicitation?: Elicitation; delivery?: "async"; turn_id?: string; question_status?: string }
