import { IMailOptions } from '../interfaces/mail.interface';

export enum MailEvents {
  SEND_SINGLE = 'mail.send',
  SEND_BULK = 'mail.send-bulk',
}

export class SendMailEvent {
  constructor(public readonly options: IMailOptions) {}
}

export class SendBulkMailEvent {
  constructor(
    public readonly baseOptions: Omit<IMailOptions, 'to'>,
    public readonly recipients: string[],
    public readonly batchSize: number = 50,
  ) {}
}
