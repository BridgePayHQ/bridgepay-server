/** A goal always has a target: required on create, never removable on edit. */
import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { SavingsPlanType } from '../schemas/savings-plan.schema';
import { CreateSavingsPlanDto, UpdateSavingsPlanDto } from './savings.dto';

const errorsOn = async (cls: new () => object, body: object, field: string) =>
  (await validate(plainToInstance(cls, body))).filter((e) => e.property === field);

const base = { pin: '1234', name: 'Rent', type: SavingsPlanType.FLEXIBLE };

describe('Savings target amount', () => {
  it('create: a missing target is rejected', async () => {
    expect(await errorsOn(CreateSavingsPlanDto, base, 'target_kobo')).toHaveLength(1);
  });

  it('create: a target under ₦100 is rejected', async () => {
    expect(await errorsOn(CreateSavingsPlanDto, { ...base, target_kobo: 9_999 }, 'target_kobo')).toHaveLength(1);
  });

  it('create: a valid target passes', async () => {
    expect(await errorsOn(CreateSavingsPlanDto, { ...base, target_kobo: 10_000 }, 'target_kobo')).toHaveLength(0);
  });

  it('edit: the target cannot be removed (null), only changed', async () => {
    expect(await errorsOn(UpdateSavingsPlanDto, { target_kobo: null }, 'target_kobo')).toHaveLength(1);
    expect(await errorsOn(UpdateSavingsPlanDto, { target_kobo: 50_000 }, 'target_kobo')).toHaveLength(0);
    expect(await errorsOn(UpdateSavingsPlanDto, { name: 'Car' }, 'target_kobo')).toHaveLength(0);
  });
});
