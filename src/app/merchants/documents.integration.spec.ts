/**
 * Registration documents against a real (in-memory) MongoDB: who may
 * upload, what is accepted, replacing a copy, and operations' review.
 */
import { Test, TestingModule } from '@nestjs/testing';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model, Types } from 'mongoose';
import {
  Merchant,
  MerchantSchema,
  MerchantStatus,
  OrganisationType,
} from './schemas/merchant.schema';
import { MerchantRole } from './schemas/merchant-user.schema';
import {
  MerchantKycDocument,
  MerchantKycDocumentSchema,
} from './schemas/merchant-document.schema';
import { MerchantDocumentsService } from './services/merchant-documents.service';
import { MerchantsService } from './services/merchants.service';
import { MerchantNotificationsService } from './services/merchant-notifications.service';
import { MerchantDocumentStore } from './services/merchant-document-store';
import { MerchantDocumentKind, MerchantDocumentStatus } from './documents';

jest.setTimeout(60_000);

const PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
);
const file = (buffer: Buffer, originalname = 'cac cert (1).pdf') => ({
  buffer,
  originalname,
  size: buffer.length,
});

describe('MerchantDocumentsService (integration)', () => {
  let mongod: MongoMemoryServer;
  let moduleRef: TestingModule;
  let service: MerchantDocumentsService;
  let merchantModel: Model<Merchant>;
  let documentModel: Model<MerchantKycDocument>;
  const stored = new Map<string, Buffer>();
  const notify = jest.fn();
  let role: MerchantRole = MerchantRole.OWNER;
  const merchantId = new Types.ObjectId();
  const staffId = new Types.ObjectId().toString();

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(mongod.getUri('bridgepay_documents_test')),
        MongooseModule.forFeature([
          { name: Merchant.name, schema: MerchantSchema },
          { name: MerchantKycDocument.name, schema: MerchantKycDocumentSchema },
        ]),
      ],
      providers: [
        MerchantDocumentsService,
        {
          provide: MerchantsService,
          useValue: {
            getContext: async () => ({
              staff: { _id: staffId, role },
              merchant: await merchantModel.findById(merchantId),
            }),
          },
        },
        { provide: MerchantNotificationsService, useValue: { notify } },
        {
          provide: MerchantDocumentStore,
          useValue: {
            put: (key: string, body: Buffer) => {
              stored.set(key, body);
              return Promise.resolve();
            },
            get: (key: string) => Promise.resolve(stored.get(key)!),
          },
        },
      ],
    }).compile();
    service = moduleRef.get(MerchantDocumentsService);
    merchantModel = moduleRef.get(getModelToken(Merchant.name));
    documentModel = moduleRef.get(getModelToken(MerchantKycDocument.name));
  });

  afterAll(async () => {
    await moduleRef.close();
    await mongod.stop();
  });

  beforeEach(async () => {
    role = MerchantRole.OWNER;
    notify.mockReset();
    stored.clear();
    await documentModel.deleteMany({});
    await merchantModel.collection.deleteMany({});
    await merchantModel.collection.insertOne({
      _id: merchantId,
      name: 'Ada Stores',
      type: OrganisationType.BUSINESS,
      status: MerchantStatus.ACTIVE,
      registration_number: 'RC1',
    });
  });

  it('lists what a business must provide, none uploaded yet', async () => {
    const list = await service.list(staffId);
    expect(list.status).toBe('incomplete');
    expect(list.can_upload).toBe(true);
    expect(list.documents.map((d) => d.kind)).toEqual([
      MerchantDocumentKind.CAC_CERTIFICATE,
      MerchantDocumentKind.CAC_STATUS_REPORT,
      MerchantDocumentKind.PROOF_OF_ADDRESS,
    ]);
    expect(list.documents.every((d) => d.document === null)).toBe(true);
  });

  it('asks a non-profit for its trustees certificate and constitution', async () => {
    await merchantModel.updateOne(
      { _id: merchantId },
      { type: OrganisationType.NON_PROFIT },
    );
    const list = await service.list(staffId);
    expect(list.documents.map((d) => d.kind)).toEqual([
      MerchantDocumentKind.CAC_IT_CERTIFICATE,
      MerchantDocumentKind.CONSTITUTION,
      MerchantDocumentKind.PROOF_OF_ADDRESS,
    ]);
  });

  it('stores an upload privately and puts it in review', async () => {
    const doc = await service.upload(
      staffId,
      MerchantDocumentKind.CAC_CERTIFICATE,
      file(PDF),
    );
    expect(doc).toMatchObject({
      status: MerchantDocumentStatus.IN_REVIEW,
      mime_type: 'application/pdf',
      file_name: 'cac cert 1.pdf',
    });
    expect(doc).not.toHaveProperty('storage_key');
    const [key] = [...stored.keys()];
    expect(key).toMatch(
      new RegExp(
        `^merchant-documents/${merchantId.toString()}/cac_certificate-.+\\.pdf$`,
      ),
    );
    expect((await service.list(staffId)).status).toBe('incomplete');
  });

  it('judges the file by its contents, not its name', async () => {
    await expect(
      service.upload(
        staffId,
        MerchantDocumentKind.CAC_CERTIFICATE,
        file(Buffer.from('MZ not really a pdf'), 'evil.pdf'),
      ),
    ).rejects.toThrow('Upload a PDF or a photo');
    expect(stored.size).toBe(0);
  });

  it('refuses a document the organisation doesn’t need, and staff who can’t upload', async () => {
    await expect(
      service.upload(staffId, MerchantDocumentKind.CONSTITUTION, file(PDF)),
    ).rejects.toThrow('isn’t one your organisation needs');
    role = MerchantRole.TREASURER;
    await expect(
      service.upload(staffId, MerchantDocumentKind.CAC_CERTIFICATE, file(PDF)),
    ).rejects.toThrow('upload documents');
    expect((await service.list(staffId)).can_upload).toBe(false);
  });

  it('a new upload replaces the earlier copy, which is kept', async () => {
    const first = await service.upload(
      staffId,
      MerchantDocumentKind.PROOF_OF_ADDRESS,
      file(PDF),
    );
    const second = await service.upload(
      staffId,
      MerchantDocumentKind.PROOF_OF_ADDRESS,
      file(PDF, 'bill.pdf'),
    );
    const list = await service.list(staffId);
    expect(
      list.documents.find(
        (d) => d.kind === MerchantDocumentKind.PROOF_OF_ADDRESS,
      )?.document?.id,
    ).toBe(second.id);
    expect((await documentModel.findById(first.id))?.status).toBe(
      MerchantDocumentStatus.REPLACED,
    );
    expect(
      (await service.adminList(merchantId.toString())).history,
    ).toHaveLength(2);
  });

  it('operations approve or reject, and the organisation is told', async () => {
    const kinds = [
      MerchantDocumentKind.CAC_CERTIFICATE,
      MerchantDocumentKind.CAC_STATUS_REPORT,
      MerchantDocumentKind.PROOF_OF_ADDRESS,
    ];
    const docs: { id: string }[] = [];
    for (const kind of kinds)
      docs.push(await service.upload(staffId, kind, file(PDF)));
    expect((await service.list(staffId)).status).toBe('in_review');

    await expect(
      service.review(docs[2].id, 'admin1', 'reject', '  '),
    ).rejects.toThrow('Say what is wrong');
    await service.review(
      docs[2].id,
      'admin1',
      'reject',
      'The bill is older than 3 months',
    );
    expect(notify).toHaveBeenLastCalledWith(
      expect.objectContaining({
        title: 'Proof of address needs another look',
        message: expect.stringContaining(
          'The bill is older than 3 months',
        ) as string,
      }),
    );
    expect((await service.list(staffId)).status).toBe('needs_attention');

    // Reviewed once only.
    await expect(
      service.review(docs[2].id, 'admin1', 'approve'),
    ).rejects.toThrow('not waiting for review');

    const fresh = await service.upload(
      staffId,
      MerchantDocumentKind.PROOF_OF_ADDRESS,
      file(PDF),
    );
    for (const id of [docs[0].id, docs[1].id, fresh.id]) {
      await service.review(id, 'admin1', 'approve');
    }
    expect((await service.list(staffId)).status).toBe('approved');
    expect(notify).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: 'Proof of address approved' }),
    );
  });

  it('operations can send back an approved document for a new copy', async () => {
    const doc = await service.upload(
      staffId,
      MerchantDocumentKind.CAC_CERTIFICATE,
      file(PDF),
    );
    await service.review(doc.id, 'admin1', 'approve');
    // Approving twice still isn't allowed.
    await expect(service.review(doc.id, 'admin1', 'approve')).rejects.toThrow(
      'not waiting for review',
    );

    const sent = await service.review(
      doc.id,
      'admin2',
      'reject',
      'We need to re-verify your CAC registration',
      'Upload a recent CAC status report.',
    );
    expect(sent.status).toBe(MerchantDocumentStatus.REJECTED);
    expect(notify).toHaveBeenLastCalledWith(
      expect.objectContaining({
        title: 'New cac certificate needed',
        message: expect.stringContaining('needs a new copy') as string,
      }),
    );
    expect((await service.list(staffId)).status).toBe('needs_attention');

    // The organisation uploads again, which goes back into review.
    const fresh = await service.upload(
      staffId,
      MerchantDocumentKind.CAC_CERTIFICATE,
      file(PDF),
    );
    expect(fresh.status).toBe(MerchantDocumentStatus.IN_REVIEW);
  });

  it('operations open the file itself', async () => {
    const doc = await service.upload(
      staffId,
      MerchantDocumentKind.CAC_CERTIFICATE,
      file(PDF),
    );
    const opened = await service.adminFile(doc.id);
    expect(opened.mime_type).toBe('application/pdf');
    expect(opened.body.equals(PDF)).toBe(true);
  });
});
