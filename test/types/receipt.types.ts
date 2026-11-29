/**
 * Compile-time assertions for the Core 1.1.2 write receipt (SDK-0 contract T17).
 * `npm run typecheck` fails if any of them stops holding. Not runtime tests: these guard types.
 */
import { Mozia, isReadable } from '../../src/index';
import type { MoziaRecordReceipt, Record as MoziaRecord, RecordWriteResult } from '../../src/index';

async function writes(m: Mozia): Promise<void> {
  const { data: created } = await m.records.create(1, 2, { title: 't' });
  const { data: updated } = await m.records.update(1, 2, 3, { title: 't' });
  const { data: patched } = await m.records.patch(1, 2, 3, { title: 't' });

  // Identity and timestamps are on both members: no narrowing needed.
  const ids: number[] = [created.id, updated.collection_id, patched.id];
  const stamp: string = created.updated_at;
  void ids;
  void stamp;

  // @ts-expect-error a write may return a receipt, which has no data
  void created.data;

  if (isReadable(created)) {
    const fields: Record<string, unknown> = created.data;
    void fields;
  } else {
    const flag: false = created.readable;
    void flag;
  }

  // The discriminant works without the guard too.
  if (patched.readable !== false) {
    void patched.data;
  }
}
void writes;

// get and query never return a receipt.
async function reads(m: Mozia): Promise<void> {
  const { data: one } = await m.records.get(1, 2, 3);
  const page = await m.records.query(1, 2);
  const fields: Record<string, unknown> = one.data;
  const first: Record<string, unknown> | undefined = page.data[0]?.data;
  void fields;
  void first;
}
void reads;

// The receipt carries exactly the identity and timestamps.
const receipt: MoziaRecordReceipt = {
  id: 1,
  app_id: 1,
  collection_id: 1,
  readable: false,
  created_at: '2026-11-29T00:00:00.000000Z',
  updated_at: '2026-11-29T00:00:00.000000Z',
};
const asResult: RecordWriteResult = receipt;
void asResult;

const notAReceipt: MoziaRecordReceipt = {
  ...receipt,
  // @ts-expect-error readable is always false on a receipt
  readable: true,
};
void notAReceipt;

// @ts-expect-error a readable record never carries readable: false
const lying: MoziaRecord = { id: 1, collection_id: 1, data: {}, readable: false, created_at: '', updated_at: '' };
void lying;
