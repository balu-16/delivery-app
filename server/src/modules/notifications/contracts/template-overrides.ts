export interface TemplateEntry {
  templateKey: string;
  locale: 'en' | 'hi' | 'te';
  channel: 'PUSH' | 'EMAIL' | 'INBOX';
  subject: string;
  body: string;
  /**
   * Override revision to send back as expectedVersion on write.
   * 0 means no override exists yet (the seeded default is showing);
   * the first publish must send expectedVersion 0 and lands as version 1.
   */
  version: number;
  source: 'default' | 'override';
  /** Seeded copy from notification_templates (null when no default row). */
  seededSubject: string | null;
  seededBody: string | null;
  placeholders: string[];
  preview: { subject: string; body: string };
}

export interface TemplateWrite {
  subject: string;
  body: string;
  expectedVersion?: number;
}

export interface TemplateHistoryEntry {
  id: string;
  version: number;
  subject: string;
  body: string;
  updated_by: string | null;
  created_at: string;
}

export const TEMPLATE_OVERRIDES = Symbol('TEMPLATE_OVERRIDES');

/** Versioned notification-template overrides; defaults stay in notification_templates. */
export interface TemplateOverrides {
  list(): Promise<TemplateEntry[]>;
  write(
    actor: string,
    templateKey: string,
    locale: string,
    channel: string,
    input: TemplateWrite,
  ): Promise<TemplateEntry>;
  history(templateKey: string, locale: string, channel: string): Promise<TemplateHistoryEntry[]>;
}
