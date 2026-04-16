export interface IEmailRecipient {
  email: string;
  name?: string;
}

export enum EmailProvider {
  RESEND = 'resend',
  NODEMAILER = 'nodemailer',
}

export interface IEmailAttachment {
  filename: string;
  content: string | Buffer;
  contentType?: string;
  cid?: string;
}

export interface IMailOptions {
  from: string;
  to: string | string[];
  subject: string;
  text?: string;
  html?: string;
  templateId?: string;
  templateData?: Record<string, any>;
  cc?: string[];
  bcc?: string[];
  replyTo?: string;
  attachments?: IEmailAttachment[];
}

export interface IEmailTrackingInfo {
  messageId: string;
  status: 'delivered' | 'bounced' | 'spam' | 'blocked';
  timestamp: Date;
  provider: EmailProvider;
  details?: Record<string, any>;
}

export interface IEmailTemplate {
  templateId: string;
  name: string;
  description: string;
  author: string;
  createdAt: Date;
  updatedAt: Date;
  variables: string[];
  locale: string;
  isActive: boolean;
  providerTemplateId?: string;
  provider: EmailProvider;
}

export interface IEmailProviderConfig {
  provider: EmailProvider;
  apiKey?: string;
  smtp?: {
    host: string;
    port: number;
    secure: boolean;
    auth: {
      user: string;
      pass: string;
    };
  };
  defaultFrom: string | IEmailRecipient;
  maxRetries?: number;
  retryDelay?: number;
}
