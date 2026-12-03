import { expect, test } from 'bun:test';
// @ts-expect-error The same standalone module is served by Ether to an isolated frame.
import { controllerInput, SaveConflict, SaveSync } from '../game/runtime.mjs';

test('maps assigned controller input to its RetroPad port and both axis directions', () => {
  expect(controllerInput({ slot: 2, type: 'button', button: 'A', down: true }, 4, ['A'])).toEqual([[1, 8, 1]]);
  expect(controllerInput({ slot: 4, type: 'axis', axis: 'lx', value: -1 }, 4, [])).toEqual([[3, 16, 0], [3, 17, 32767]]);
  expect(controllerInput({ slot: 5, type: 'button', button: 'A', down: true }, 4, ['A'])).toEqual([]);
  expect(controllerInput({ slot: 1, type: 'axis', axis: 'constructor', value: 0 }, 4, [])).toEqual([]);
});

test('a competing save preserves the local copy and requires explicit consent to overwrite', async () => {
  let revision = '"1"';
  let stored = Uint8Array.of(11);
  const puts: string[] = [];
  const sync = new SaveSync(async (_url: string, request: RequestInit) => {
    if (request.method !== 'PUT') return new Response(stored, { headers: { ETag: revision } });
    const previous = new Headers(request.headers).get('If-Match')!;
    puts.push(previous);
    if (previous !== revision) return new Response(null, { status: 412 });
    stored = request.body as Uint8Array<ArrayBuffer>;
    revision = '"3"';
    return new Response(null, { status: 204, headers: { ETag: revision } });
  });

  await sync.read('sram', '/old/sram');
  revision = '"2"';
  stored = Uint8Array.of(12);
  await expect(sync.write('sram', '/old/sram', Uint8Array.of(71))).rejects.toBeInstanceOf(SaveConflict);
  await expect(sync.write('sram', '/new/sram', Uint8Array.of(99))).rejects.toBeInstanceOf(SaveConflict);
  expect(puts).toEqual(['"1"']);
  expect(stored).toEqual(Uint8Array.of(12));
  await sync.write('sram', '/new/sram', Uint8Array.of(99), { overwrite: true });
  expect(puts).toEqual(['"1"', '"2"']);
  expect(stored).toEqual(Uint8Array.of(71));
});
